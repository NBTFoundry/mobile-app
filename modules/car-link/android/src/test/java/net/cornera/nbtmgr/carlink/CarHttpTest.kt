// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import java.io.ByteArrayInputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.Socket
import java.net.SocketAddress
import javax.net.SocketFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CarHttpTest {
  /** A car that answers 403; each write to it. */
  private class Car : SocketFactory() {
    val writes = mutableListOf<String>()
    private val reply = "HTTP/1.1 403 Result\r\nContent-Type: text/plain\r\nContent-Length: 19\r\nConnection: close\r\n\r\nERR authentication\n"

    override fun createSocket(): Socket = object : Socket() {
      private val replied = ByteArrayInputStream(reply.toByteArray())
      override fun connect(endpoint: SocketAddress?, timeout: Int) = Unit
      override fun setSoTimeout(timeout: Int) = Unit
      override fun setTcpNoDelay(on: Boolean) = Unit
      override fun getInputStream() = replied
      override fun getOutputStream() = object : OutputStream() {
        override fun write(b: Int) { writes += b.toChar().toString() }
        override fun write(b: ByteArray, off: Int, len: Int) { writes += String(b, off, len) }
      }
    }
    override fun createSocket(host: String?, port: Int) = createSocket()
    override fun createSocket(host: String?, port: Int, local: InetAddress?, localPort: Int) = createSocket()
    override fun createSocket(host: InetAddress?, port: Int) = createSocket()
    override fun createSocket(host: InetAddress?, port: Int, local: InetAddress?, localPort: Int) = createSocket()
  }

  @Test fun sendsATextRequestInOnePieceSoThatARefusalIsRead() {
    val car = Car()
    val response = CarHttp(car).send(Target("172.16.222.1", 8080, false), "172.16.222.1:8080", "POST", "/v1/companion",
      mapOf("X-NBT-Key" to "ab".repeat(32), "X-NBT-Nonce" to "cd".repeat(32), "X-NBT-Signature" to "3006020101020101"), Body.Text("ha-bridge\n")) { _, _ -> }
    assertEquals(403, response.status)
    assertEquals(1, car.writes.size)
    assertTrue(car.writes[0].startsWith("POST /v1/companion HTTP/1.1\r\n"))
    assertTrue(car.writes[0].endsWith("\r\n\r\nha-bridge\n"))
  }
}
