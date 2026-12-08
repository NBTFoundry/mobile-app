// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import java.io.File
import java.io.IOException

/** HTTP over one framed cable request. No socket factory, IP or network fallback. */
class UsbHttp(private val accessory: UsbAccessoryLink) {
  fun send(host: String, method: String, route: String, headers: Map<String, String>, body: Body?,
           save: File?, progress: (Long, Long) -> Unit): CarResponse {
    RouteGuard.checkUsb(host, method, route)
    var channel = accessory.channel(host)
    val text = (body as? Body.Text)?.text?.toByteArray(Charsets.UTF_8)
    val length = text?.size?.toLong() ?: (body as? Body.Upload)?.size ?: 0L
    try {
      // RESET: the car started over (App Manager reopened) and served nothing of this request.
      return try { exchange(channel, host, method, route, headers, body, text, length, save, progress) }
      catch (e: LinkException) {
        if (e.message != "usb-reset") throw e
        channel = accessory.again(host)
        try { exchange(channel, host, method, route, headers, body, text, length, save, progress) }
        catch (again: LinkException) { throw if (again.message == "usb-reset") LinkException("usb-lost") else again }
      }
    } catch (e: LinkException) { accessory.close(); throw e }
    catch (e: IOException) { accessory.close(); throw LinkException("usb-lost") }
    catch (e: InterruptedException) { accessory.close(); throw LinkException("cancelled") }
  }
  private fun exchange(channel: UsbWire, host: String, method: String, route: String, headers: Map<String, String>,
                       body: Body?, text: ByteArray?, length: Long, save: File?, progress: (Long, Long) -> Unit): CarResponse {
      val input = channel.open()
      channel.data(HttpWire.head(method, route, host, headers, length))
      if (text != null) channel.data(text)
      if (body is Body.Upload) {
        body.file.inputStream().use { file ->
          val buffer = ByteArray(64 * 1024) // a progress step, as over Wi-Fi
          var sent = 0L
          while (sent < body.size && !channel.earlyReply) {
            progress(sent, body.size) // cancellation remains responsive at every bounded write
            val n = file.read(buffer, 0, minOf(buffer.size.toLong(), body.size - sent).toInt())
            if (n <= 0) throw LinkException("file")
            channel.data(buffer, n); sent += n
          }
          progress(sent, body.size)
          if (sent == body.size && file.read() >= 0) throw LinkException("file")
        }
      }
      channel.end()
      val result = HttpWire.readResponse(input, save, if (route == "/v1/apps/icon") 128L * 1024 else HttpWire.SAVED_MAX)
      if (input.read() != -1) throw LinkException("bad-reply")
      return result
  }
}
