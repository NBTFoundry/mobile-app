// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Transport-neutral established-stream framing; a future accepted iPhone stream uses this contract. */
class UsbWire(private val raw: InputStream, private val out: OutputStream,
              private val writeSeconds: Long = WRITE_SECONDS, private val helloSeconds: Long = HELLO_SECONDS,
              private val disconnect: () -> Unit) {
  data class Frame(val kind: Int, val id: Int, val data: ByteArray = byteArrayOf())
  private val replies = ArrayBlockingQueue<Frame>(4)
  private val credits = ArrayBlockingQueue<Boolean>(1)
  @Volatile private var closed = false
  @Volatile private var requestId = 0
  @Volatile var earlyReply = false
    private set
  private var counter = 0
  @Volatile private var awaitingCredit = false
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
    heartbeat.scheduleAtFixedRate({
      try { write(HEARTBEAT, 0) } catch (_: Exception) { close() }
    }, 2, 2, TimeUnit.SECONDS)
    reader.start()
  }

  fun write(kind: Int, id: Int, data: ByteArray = byteArrayOf()) {
    if (closed) throw LinkException("usb-lost")
    val bytes = encode(Frame(kind, id, data))
    val sent = try { writer.submit { out.write(bytes); out.flush() } }
      catch (_: RejectedExecutionException) { throw LinkException("usb-lost") }
    try { sent.get(writeSeconds, TimeUnit.SECONDS) }
    catch (_: TimeoutException) { close(); throw LinkException("usb-lost") }
    catch (_: ExecutionException) { close(); throw LinkException("usb-lost") }
    catch (_: java.util.concurrent.CancellationException) { throw LinkException("usb-lost") }
  }

  fun isClosed() = closed

  fun hello(): String {
    write(HELLO, 0)
    // No answer: the cable reaches a car whose App Manager is not open.
    val frame = replies.poll(helloSeconds, TimeUnit.SECONDS) ?: throw LinkException("usb-cable")
    if (closed || frame.kind == RESET) throw LinkException("usb-lost")
    if (frame.kind != HELLO || frame.id != 0) throw LinkException("bad-reply")
    val target = frame.data.toString(Charsets.US_ASCII)
    if (!TARGET.matches(target)) throw LinkException("bad-reply")
    return target
  }

  fun open(): InputStream {
    if (closed || counter == Int.MAX_VALUE || replies.isNotEmpty()) throw LinkException("usb-lost")
    requestId = ++counter
    earlyReply = false
    credits.clear()
    write(OPEN, requestId)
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
      awaitingCredit = true
      write(DATA, requestId, bytes.copyOfRange(offset, offset + n))
      if (credits.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS) != true) throw LinkException(if (closed) "usb-lost" else "timeout")
      offset += n
    }
  }
  fun end() = write(END, requestId)
  fun close() {
    if (closed) return
    closed = true
    disconnect()
    heartbeat.shutdownNow()
    writer.shutdownNow()
    replies.clear(); replies.offer(Frame(RESET, requestId)); credits.offer(false)
    reader.interrupt()
  }
  private fun next(): Frame {
    val frame = replies.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS) ?: throw LinkException("timeout")
    if (closed || frame.kind == RESET) throw LinkException("usb-lost")
    return frame
  }
  private fun readLoop() {
    try {
      // Always drain a complete raw USB transfer before parsing individual bytes.
      val transfer = ByteArray(32768)
      var pending = byteArrayOf()
      while (!closed) {
        val n = raw.read(transfer)
        if (n < 0) break
        if (n == 0) continue
        pending += transfer.copyOf(n)
        var used = 0
        while (pending.size - used >= HEADER) {
          val size = frameSize(pending, used)
          if (pending.size - used < size) break
          val head = ByteBuffer.wrap(pending, used, HEADER)
          head.position(used + 8)
          val id = head.int
          val kind = pending[used + 4].toInt()
          if ((kind == HELLO) != (id == 0) || id != requestId) throw LinkException("bad-reply")
          val frame = Frame(kind, id, pending.copyOfRange(used + HEADER, used + size))
          if (kind == ACK) {
            if (!awaitingCredit) throw LinkException("bad-reply")
            awaitingCredit = false
            if (!credits.offer(true)) throw LinkException("bad-reply")
          } else {
            if (kind == DATA) earlyReply = true
            if (!replies.offer(frame)) throw LinkException("bad-reply")
          }
          used += size
        }
        pending = pending.copyOfRange(used, pending.size)
        if (pending.size > HEADER + PAYLOAD) throw LinkException("bad-reply")
      }
    } catch (_: Exception) {
      // Fixed error only; descriptor, identity and request bytes never reach logs.
    } finally { close() }
  }
  companion object {
    const val HELLO = 1; const val OPEN = 2; const val DATA = 3
    const val END = 4; const val RESET = 5; const val ACK = 6; const val HEARTBEAT = 7
    const val HEADER = 12; const val PAYLOAD = 4096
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
    fun encode(frame: Frame): ByteArray {
      if (frame.data.size > PAYLOAD || frame.kind !in HELLO..HEARTBEAT) throw LinkException("bad-request")
      return ByteBuffer.allocate(HEADER + frame.data.size).putInt(0x4e425531).put(frame.kind.toByte())
        .put(0).putShort(frame.data.size.toShort()).putInt(frame.id).put(frame.data).array()
    }
  }
}
