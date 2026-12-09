// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink
import org.junit.Assert.*
import org.junit.Test
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.io.DataInputStream
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class UsbWireTest {
  @Test fun boundedHeadersRejectMalformedLengthsAndReservedBits() {
    val bytes = UsbWire.encode(UsbWire.Frame(UsbWire.DATA, 1, ByteArray(4096)))
    assertEquals(4108, UsbWire.frameSize(bytes))
    for (offset in listOf(0, 5, 6)) {
      val bad = bytes.copyOf(); bad[offset] = 127
      try { UsbWire.frameSize(bad); fail("accepted malformed header") } catch (_: LinkException) { }
    }
  }
  @Test fun roundTripUsesCreditsAndPreservesSplitFrames() {
    val incoming = PipedInputStream(32768); val hostOut = PipedOutputStream(incoming)
    val hostIn = PipedInputStream(32768); val outgoing = PipedOutputStream(hostIn)
    val failure = AtomicReference<Throwable?>()
    val consumed = java.util.concurrent.CountDownLatch(1)
    val target = "usb:" + "ab".repeat(16) + ":worker"
    fun receive(): UsbWire.Frame {
      val data = DataInputStream(hostIn)
      val head = ByteArray(12); data.readFully(head)
      val size = UsbWire.frameSize(head) - 12
      val body = ByteArray(size); data.readFully(body)
      val id = java.nio.ByteBuffer.wrap(head, 8, 4).int
      return UsbWire.Frame(head[4].toInt(), id, body)
    }
    fun send(frame: UsbWire.Frame) {
      val data = UsbWire.encode(frame)
      for (byte in data) { hostOut.write(byte.toInt()); hostOut.flush() }
    }
    val wire = UsbWire(incoming, outgoing, disconnect = { incoming.close(); outgoing.close() })
    val host = thread {
      try {
        assertEquals(UsbWire.HELLO, receive().kind)
        send(UsbWire.Frame(UsbWire.HELLO, 0, target.toByteArray()))
        assertEquals(UsbWire.OPEN, receive().kind)
        val request = receive(); assertArrayEquals("request".toByteArray(), request.data)
        send(UsbWire.Frame(UsbWire.ACK, request.id))
        assertEquals(UsbWire.END, receive().kind)
        send(UsbWire.Frame(UsbWire.DATA, request.id, "reply".toByteArray()))
        assertEquals(UsbWire.ACK, receive().kind)
        send(UsbWire.Frame(UsbWire.END, request.id))
        consumed.await(3, java.util.concurrent.TimeUnit.SECONDS)
      } catch (e: Throwable) { failure.set(e) }
    }
    try {
      assertEquals(target, wire.hello())
      val input = wire.open(); wire.data("request".toByteArray()); wire.end()
      assertEquals("reply", input.readBytes().toString(Charsets.UTF_8))
      consumed.countDown()
      host.join(3000); assertFalse(host.isAlive)
      failure.get()?.let { throw AssertionError(it) }
    } finally { wire.close(); hostIn.close(); hostOut.close() }
  }
  @Test fun aCarThatStopsReadingFailsTheWriteInsteadOfHangingIt() {
    val incoming = PipedInputStream(64)
    val feed = PipedOutputStream(incoming)
    val stuck = java.util.concurrent.CountDownLatch(1)
    val blocked = object : java.io.OutputStream() {
      override fun write(b: Int) { stuck.await() }
      override fun write(b: ByteArray, off: Int, len: Int) { stuck.await() }
    }
    val wire = UsbWire(incoming, blocked, writeSeconds = 1, disconnect = { })
    try {
      val started = System.nanoTime()
      try { wire.write(UsbWire.OPEN, 1); fail("a blocked write returned") }
      catch (e: LinkException) { assertEquals("usb-lost", e.message) }
      assertTrue(System.nanoTime() - started < 4_000_000_000L)
      // The stream is kept: closing it under its reader would leave the accessory unusable.
      assertFalse(wire.isClosed()); assertFalse(wire.ready())
      try { wire.write(UsbWire.OPEN, 2); fail("a stalled stream accepted a write") }
      catch (e: LinkException) { assertEquals("usb-lost", e.message) }
      val asked = System.nanoTime()
      try { wire.hello(); fail("a car that reads nothing answered") }
      catch (e: LinkException) { assertEquals("usb-cable", e.message) }
      assertTrue(System.nanoTime() - asked < 1_000_000_000L)
    } finally { stuck.countDown(); wire.close(); feed.close() }
  }
  /** A scripted car on piped streams. */
  private class Car(script: Car.() -> Unit) {
    val incoming = PipedInputStream(32768); private val hostOut = PipedOutputStream(incoming)
    private val hostIn = PipedInputStream(32768); val outgoing = PipedOutputStream(hostIn)
    val target = "usb:" + "ab".repeat(16) + ":worker"
    val failure = AtomicReference<Throwable?>()
    val wire = UsbWire(incoming, outgoing, disconnect = { incoming.close(); outgoing.close() })
    // A pipe fails its reader once the thread that wrote to it has ended: this one stays until
    // the test has read the last reply.
    private val done = java.util.concurrent.CountDownLatch(1)
    private val host = thread { try { script() } catch (e: Throwable) { failure.set(e) } finally { done.await() } }
    /** The next frame that is not a heartbeat. */
    fun receive(): UsbWire.Frame {
      val data = DataInputStream(hostIn)
      while (true) {
        val head = ByteArray(12); data.readFully(head)
        val body = ByteArray(UsbWire.frameSize(head) - 12); data.readFully(body)
        if (head[4].toInt() != UsbWire.HEARTBEAT) return UsbWire.Frame(head[4].toInt(), java.nio.ByteBuffer.wrap(head, 8, 4).int, body)
      }
    }
    fun hostOutWrite(bytes: ByteArray) { hostOut.write(bytes); hostOut.flush() }
    fun send(kind: Int, id: Int, text: String = "") { hostOut.write(UsbWire.encode(UsbWire.Frame(kind, id, text.toByteArray()))); hostOut.flush() }
    fun serve(reply: String) {
      val open = receive(); assertEquals(UsbWire.OPEN, open.kind)
      assertEquals(UsbWire.DATA, receive().kind); send(UsbWire.ACK, open.id)
      assertEquals(UsbWire.END, receive().kind)
      send(UsbWire.DATA, open.id, reply); assertEquals(UsbWire.ACK, receive().kind); send(UsbWire.END, open.id)
    }
    fun ask(): String { val input = wire.open(); wire.data("request".toByteArray()); wire.end(); return input.readBytes().toString(Charsets.UTF_8) }
    fun finish() {
      done.countDown(); host.join(3000); assertFalse(host.isAlive)
      wire.close(); hostIn.close(); hostOut.close()
      failure.get()?.let { throw AssertionError(it) }
    }
  }
  @Test fun aSessionEndedHereStartsAgainOnTheSameStream() {
    val car = Car {
      assertEquals(UsbWire.HELLO, receive().kind); send(UsbWire.HELLO, 0, target)
      val open = receive(); assertEquals(UsbWire.OPEN, open.kind)
      assertEquals(UsbWire.HELLO, receive().kind)
      // What the car still had under way for the old request comes before its answer.
      send(UsbWire.DATA, open.id, "stale"); send(UsbWire.END, open.id)
      send(UsbWire.HELLO, 0, target)
      serve("fresh")
    }
    assertEquals(car.target, car.wire.hello())
    car.wire.open()
    car.wire.reset()
    assertFalse(car.wire.ready()); assertFalse(car.wire.isClosed())
    try { car.wire.open(); fail("a request without a session") } catch (e: LinkException) { assertEquals("usb-lost", e.message) }
    assertEquals(car.target, car.wire.hello())
    assertTrue(car.wire.ready())
    assertEquals("fresh", car.ask())
    car.finish()
  }
  @Test fun aCarThatGrantsAWindowGetsSeveralFramesAtOnce() {
    val body = ByteArray(40 * UsbWire.PAYLOAD) { it.toByte() }
    val reply = ByteArray(20 * UsbWire.PAYLOAD) { (it * 7).toByte() }
    val most = java.util.concurrent.atomic.AtomicInteger()
    val car = Car {
      assertEquals(UsbWire.HELLO, receive().kind); send(UsbWire.HELLO, 0, target)
      // An older manager: the id is any id, every frame waits for its answer.
      val first = receive(); assertEquals(UsbWire.OPEN, first.kind); assertEquals(UsbWire.OFFER + 1, first.id)
      assertEquals(UsbWire.DATA, receive().kind); send(UsbWire.ACK, first.id)
      assertEquals(UsbWire.DATA, receive().kind); send(UsbWire.ACK, first.id)
      assertEquals(UsbWire.END, receive().kind); send(UsbWire.END, first.id)
      // One that knows grants the window on the next session.
      assertEquals(UsbWire.HELLO, receive().kind); send(UsbWire.HELLO, 0, target)
      val asked = receive(); assertEquals(UsbWire.OFFER + 1, asked.id)
      send(UsbWire.HEARTBEAT, UsbWire.WINDOW)
      assertEquals(UsbWire.DATA, receive().kind); send(UsbWire.ACK, asked.id)
      assertEquals(UsbWire.END, receive().kind); send(UsbWire.END, asked.id)
      val open = receive(); assertEquals(UsbWire.OFFER + 2, open.id)
      var held = 0
      val received = java.io.ByteArrayOutputStream()
      while (true) {
        val frame = receive()
        if (frame.kind == UsbWire.END) break
        assertEquals(UsbWire.DATA, frame.kind); received.write(frame.data)
        // Answers come a window at a time: the phone must send that many without them.
        if (++held == UsbWire.WINDOW || received.size() == body.size) {
          most.set(maxOf(most.get(), held)); repeat(held) { send(UsbWire.ACK, open.id) }; held = 0
        }
      }
      assertTrue(received.toByteArray().contentEquals(body))
      // The reply: a window of frames before the first answer is read.
      var sent = 0
      while (sent < reply.size) {
        var flying = 0
        while (flying < UsbWire.WINDOW && sent < reply.size) {
          hostOutWrite(UsbWire.encode(UsbWire.DATA, open.id, reply, sent, UsbWire.PAYLOAD)); sent += UsbWire.PAYLOAD; ++flying
        }
        repeat(flying) { assertEquals(UsbWire.ACK, receive().kind) }
      }
      send(UsbWire.END, open.id)
    }
    assertEquals(car.target, car.wire.hello())
    car.wire.open(); car.wire.data(ByteArray(2 * UsbWire.PAYLOAD)); car.wire.end()
    car.wire.reset()
    assertEquals(car.target, car.wire.hello())
    car.wire.open().also { car.wire.data(ByteArray(1)); car.wire.end(); assertEquals(-1, it.read()) }
    val input = car.wire.open(); car.wire.data(body); car.wire.end()
    assertTrue(input.readBytes().contentEquals(reply))
    assertEquals(UsbWire.WINDOW, most.get())
    car.finish()
  }
  @Test fun aCarThatStartedOverRefusesTheRequestAndTakesItAfterAHandshake() {
    val car = Car {
      assertEquals(UsbWire.HELLO, receive().kind); send(UsbWire.HELLO, 0, target)
      val open = receive(); assertEquals(UsbWire.OPEN, open.kind)
      send(UsbWire.RESET, open.id)
      while (true) { val frame = receive(); if (frame.kind == UsbWire.HELLO) break }
      send(UsbWire.HELLO, 0, target)
      send(UsbWire.HELLO, 0, target) // a late second answer is passed over
      serve("served")
    }
    assertEquals(car.target, car.wire.hello())
    try { car.ask(); fail("a refused request was answered") } catch (e: LinkException) { assertEquals("usb-reset", e.message) }
    assertFalse(car.wire.isClosed())
    assertEquals(car.target, car.wire.hello())
    assertEquals("served", car.ask())
    car.finish()
  }
  @Test fun aSilentCarAnswersTheHandshakeWithOpenAppManager() {
    val incoming = PipedInputStream(64)
    val feed = PipedOutputStream(incoming)
    val wire = UsbWire(incoming, java.io.ByteArrayOutputStream(), helloSeconds = 1, disconnect = { })
    try {
      try { wire.hello(); fail("a silent car answered") }
      catch (e: LinkException) { assertEquals("usb-cable", e.message) }
    } finally { wire.close(); feed.close() }
  }
  @Test fun repeatedResetAndHelloDiscardsInFlightReplies() {
    val cycles = 50
    val car = Car {
      repeat(cycles) {
        assertEquals(UsbWire.HELLO, receive().kind); send(UsbWire.HELLO, 0, target)
        val open = receive(); assertEquals(UsbWire.OPEN, open.kind)
        assertEquals(UsbWire.END, receive().kind)
        send(UsbWire.END, open.id)
      }
    }
    repeat(cycles) {
      assertEquals(car.target, car.wire.hello())
      car.wire.open(); car.wire.end()
      car.wire.reset()
    }
    car.finish()
  }
}
