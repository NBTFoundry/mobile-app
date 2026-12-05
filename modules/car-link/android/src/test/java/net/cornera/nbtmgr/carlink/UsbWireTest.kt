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
    val wire = UsbWire(incoming, outgoing) { incoming.close(); outgoing.close() }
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
}
