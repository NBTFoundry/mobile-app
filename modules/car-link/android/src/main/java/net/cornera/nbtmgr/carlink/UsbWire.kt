// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Transport-neutral established-stream framing; a future accepted iPhone stream uses this contract.
 *
 * One of these lives as long as the accessory stream itself. A read on an Android accessory
 * cannot be interrupted, and closing the descriptor under it leaves that read waiting in the
 * kernel: the accessory then cannot be opened again, or the old read takes the car's next
 * answer. So ending a session ([reset]) keeps the stream and its reader, and the next one starts
 * with a new handshake on it ([hello]); only a stream that failed is closed ([close]).
 *
 * Each DATA frame is answered by one ACK. A side keeps one unanswered, unless the car grants a
 * window: this side asks for [WINDOW] in the id of a session's first OPEN ([OFFER], which an
 * older manager takes as any id), and a manager that knows answers with a HEARTBEAT frame whose
 * id is the window both sides then use.
 */
class UsbWire(private val raw: InputStream, private val out: OutputStream,
              private val writeSeconds: Long = WRITE_SECONDS, private val helloSeconds: Long = HELLO_SECONDS,
              private val disconnect: () -> Unit) {
  data class Frame(val kind: Int, val id: Int, val data: ByteArray = byteArrayOf())
  private val replies = ArrayBlockingQueue<Frame>(WINDOW + 4)
  /** Guards [unacked] and [lost]. */
  private val flow = Object()
  /** DATA frames sent that the car has not answered. */
  private var unacked = 0
  /** The session ended: nothing waits for the car any more. */
  private var lost = false
  @Volatile private var window = 1
  @Volatile private var closed = false
  /** A handshake stands: requests may be sent. */
  @Volatile private var session = false
  /** A handshake was sent: everything before the car's answer belongs to an older session. */
  @Volatile private var syncing = false
  /** The car answered RESET: it holds no session for this request and served nothing of it. */
  @Volatile private var refused = false
  /** A write the car has not taken yet; nothing else is written until it has. */
  @Volatile private var stalled: Future<*>? = null
  private var beat: ScheduledFuture<*>? = null
  @Volatile private var requestId = 0
  @Volatile var earlyReply = false
    private set
  private var counter = 0
  private val reader = Thread({ readLoop() }, "nbt-usb-reader")
  private val heartbeat = Executors.newSingleThreadScheduledExecutor { run ->
    Thread(run, "nbt-usb-heartbeat").apply { isDaemon = true }
  }
  // The car reads nothing while App Manager is closed: an accessory write then blocks in the
  // kernel, beyond interruption. Only this thread ever waits there; callers give up in time.
  private val writer = Executors.newSingleThreadExecutor { run ->
    Thread(run, "nbt-usb-writer").apply { isDaemon = true }
  }
  init {
    reader.isDaemon = true
    beats()
    reader.start()
  }
  @Synchronized private fun beats() {
    if (closed || beat?.isDone == false) return
    beat = try {
      heartbeat.scheduleWithFixedDelay({ try { write(HEARTBEAT, 0) } catch (_: Exception) { } }, 2, 2, TimeUnit.SECONDS)
    } catch (_: RejectedExecutionException) { null }
  }

  fun write(kind: Int, id: Int, data: ByteArray = byteArrayOf(), offset: Int = 0, size: Int = data.size) {
    if (closed || stalled != null) throw LinkException("usb-lost")
    val bytes = encode(kind, id, data, offset, size)
    val sent = try { writer.submit { out.write(bytes); out.flush() } }
      catch (_: RejectedExecutionException) { throw LinkException("usb-lost") }
    try { sent.get(writeSeconds, TimeUnit.SECONDS) }
    catch (_: TimeoutException) { stall(sent); throw LinkException("usb-lost") }
    catch (_: ExecutionException) { close(); throw LinkException("usb-lost") }
    catch (_: java.util.concurrent.CancellationException) { throw LinkException("usb-lost") }
  }
  /** The car reads nothing (App Manager is closed): the frame goes out whole when it reads again. */
  @Synchronized private fun stall(sent: Future<*>) {
    if (closed) return
    stalled = sent
    beat?.cancel(false)
    release()
  }
  private fun release() {
    synchronized(replies) {
      session = false
      replies.clear(); replies.offer(Frame(RESET, requestId))
    }
    synchronized(flow) { lost = true; flow.notifyAll() }
  }

  /** The stream itself is gone; a new one has to be opened. */
  fun isClosed() = closed
  /** A session stands on a stream that works. */
  fun ready() = !closed && session && stalled == null
  /** Ends the session and whatever waits on it; the stream stays for the next handshake. */
  fun reset() { if (!closed) release() }

  /** Starts a session, on a new stream or over an older session: the car starts over at HELLO. */
  fun hello(): String {
    if (closed) throw LinkException("usb-lost")
    val waiting = stalled
    if (waiting != null) {
      // Still not taken: App Manager is not open on the car.
      if (!waiting.isDone) throw LinkException("usb-cable")
      stalled = null
      beats()
    }
    synchronized(replies) {
      session = false; refused = false
      syncing = true
      window = 1
      counter = OFFER // this session's first request asks for the window
      replies.clear()
    }
    synchronized(flow) { unacked = 0; lost = false }
    write(HELLO, 0)
    // No answer: the cable reaches a car whose App Manager is not open.
    val frame = replies.poll(helloSeconds, TimeUnit.SECONDS) ?: throw LinkException("usb-cable")
    if (closed || frame.kind == RESET) throw LinkException("usb-lost")
    if (frame.kind != HELLO || frame.id != 0) throw LinkException("bad-reply")
    val target = frame.data.toString(Charsets.US_ASCII)
    if (!TARGET.matches(target)) throw LinkException("bad-reply")
    synchronized(replies) {
      if (closed) throw LinkException("usb-lost")
      session = true
    }
    return target
  }

  fun open(): InputStream {
    val id = synchronized(replies) {
      if (!ready() || counter == Int.MAX_VALUE || replies.isNotEmpty()) throw LinkException("usb-lost")
      requestId = ++counter
      earlyReply = false
      refused = false
      synchronized(flow) { unacked = 0 }
      requestId
    }
    write(OPEN, id)
    return object : InputStream() {
      var pending = byteArrayOf()
      var offset = 0
      var ended = false
      override fun read(): Int {
        val b = ByteArray(1)
        return if (read(b, 0, 1) < 0) -1 else b[0].toInt() and 255
      }
      override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        if (ended) return -1
        if (offset == pending.size) {
          val frame = next()
          if (frame.id != requestId) throw LinkException("bad-reply")
          if (frame.kind == END) { ended = true; return -1 }
          if (frame.kind != DATA || frame.data.isEmpty()) throw LinkException("bad-reply")
          pending = frame.data; offset = 0
        }
        val n = minOf(len, pending.size - offset)
        pending.copyInto(b, off, offset, offset + n); offset += n
        if (offset == pending.size) write(ACK, requestId)
        return n
      }
    }
  }

  fun data(bytes: ByteArray, size: Int = bytes.size) {
    var offset = 0
    while (offset < size && !earlyReply) {
      val n = minOf(PAYLOAD, size - offset)
      answered(below = window)
      synchronized(flow) { ++unacked }
      write(DATA, requestId, bytes, offset, n)
      offset += n
      // Without a window (an older manager) nothing follows a frame before its answer.
      if (window == 1) answered(below = 1)
    }
  }
  /** Waits until fewer than `below` DATA frames are unanswered. */
  private fun answered(below: Int) {
    synchronized(flow) {
      val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS)
      while (unacked >= below && !lost) {
        val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
        if (left <= 0) throw LinkException("timeout")
        flow.wait(left)
      }
      if (lost) throw LinkException(if (refused && !closed) "usb-reset" else "usb-lost")
    }
  }
  fun end() = write(END, requestId)
  fun close() {
    if (closed) return
    closed = true
    disconnect()
    heartbeat.shutdownNow()
    writer.shutdownNow()
    release()
    reader.interrupt()
  }
  private fun next(): Frame {
    val frame = replies.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS) ?: throw LinkException("timeout")
    if (frame.kind == RESET) throw LinkException(if (refused && !closed) "usb-reset" else "usb-lost")
    if (closed) throw LinkException("usb-lost")
    return frame
  }
  private fun readLoop() {
    try {
      // A read always has room for a complete raw USB transfer, after what is left of a frame.
      val pending = ByteArray(2 * TRANSFER)
      var filled = 0
      while (!closed) {
        val n = raw.read(pending, filled, pending.size - filled)
        if (n < 0) break
        if (n == 0) continue
        filled += n
        var used = 0
        while (filled - used >= HEADER) {
          val size = frameSize(pending, used)
          if (filled - used < size) break
          val id = ByteBuffer.wrap(pending, used + 8, 4).int
          val kind = pending[used + 4].toInt()
          if ((kind == HELLO) != (id == 0)) throw LinkException("bad-reply")
          synchronized(replies) {
            if (syncing || kind == HELLO) {
              // Until the car answers a handshake, frames are an older session's; an answer
              // nobody waits for is one that came late.
              if (syncing && kind == HELLO) {
                syncing = false
                if (!replies.offer(Frame(kind, id, pending.copyOfRange(used + HEADER, used + size)))) throw LinkException("bad-reply")
              }
            } else if (kind == HEARTBEAT) {
              // The car's answer to the window asked for; it never sends more than it was asked.
              if (id !in 2..WINDOW || window != 1) throw LinkException("bad-reply")
              window = id
            } else if (kind == ACK && id in (OFFER + 1) until requestId) {
              // An upload the car refused early: its last frames are answered after the reply.
            } else if (id != requestId) {
              throw LinkException("bad-reply")
            } else if (kind == RESET) {
              refused = true
              replies.clear(); replies.offer(Frame(kind, id))
              synchronized(flow) { lost = true; flow.notifyAll() }
            } else if (kind == ACK) {
              synchronized(flow) {
                if (unacked == 0) throw LinkException("bad-reply")
                --unacked; flow.notifyAll()
              }
            } else {
              if (kind == DATA) earlyReply = true
              if (!replies.offer(Frame(kind, id, pending.copyOfRange(used + HEADER, used + size)))) throw LinkException("bad-reply")
            }
          }
          used += size
        }
        System.arraycopy(pending, used, pending, 0, filled - used)
        filled -= used
        if (filled > HEADER + PAYLOAD) throw LinkException("bad-reply")
      }
    } catch (_: Exception) {
      // Fixed error only; descriptor, identity and request bytes never reach logs.
    } finally { close() }
  }
  companion object {
    const val HELLO = 1; const val OPEN = 2; const val DATA = 3
    const val END = 4; const val RESET = 5; const val ACK = 6; const val HEARTBEAT = 7
    const val HEADER = 12; const val PAYLOAD = 4096
    /** DATA frames in flight, when the car grants it; asked for in a session's request ids. */
    const val WINDOW = 16
    const val OFFER = 0x57000000 or (WINDOW shl 16)
    /** More than the largest accessory transfer (16 KiB) and than a window of frames. */
    private const val TRANSFER = 32768
    const val TIMEOUT_SECONDS = 120L
    const val WRITE_SECONDS = 5L; const val HELLO_SECONDS = 5L
    val TARGET = Regex("^usb:[0-9a-f]{32}:worker$")
    fun frameSize(data: ByteArray, offset: Int = 0): Int {
      if (data.size - offset < HEADER) throw LinkException("bad-reply")
      val b = ByteBuffer.wrap(data, offset, HEADER)
      if (b.int != 0x4e425531) throw LinkException("bad-reply")
      val kind = b.get().toInt(); val reserved = b.get().toInt(); val size = b.short.toInt() and 65535
      if (kind !in HELLO..HEARTBEAT || reserved != 0 || size > PAYLOAD || (kind != DATA && kind != HELLO && size != 0)) {
        throw LinkException("bad-reply")
      }
      return HEADER + size
    }
    fun encode(frame: Frame): ByteArray = encode(frame.kind, frame.id, frame.data, 0, frame.data.size)
    fun encode(kind: Int, id: Int, data: ByteArray, offset: Int, size: Int): ByteArray {
      if (size > PAYLOAD || kind !in HELLO..HEARTBEAT) throw LinkException("bad-request")
      return ByteBuffer.allocate(HEADER + size).putInt(0x4e425531).put(kind.toByte())
        .put(0).putShort(size.toShort()).putInt(id).put(data, offset, size).array()
    }
  }
}
