// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.devicekey

import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The reader key signs while the phone is locked: one request alone, and never as a pairing key. */
class ReaderTextTest {
  private val nonce = "01".repeat(32)
  private val usb = "usb:" + "ab".repeat(16) + ":worker"

  private fun text(body: String, route: String = "/v1/companion", method: String = "POST",
    domain: String = "NBT-REQ-1", host: String = "172.16.222.1:8080"): String {
    val hash = Hex.encode(MessageDigest.getInstance("SHA-256").digest(body.toByteArray()))
    return "$domain\n$method\n$route\n$host\n$nonce\n${body.length}\n$hash\n"
  }

  @Test fun signsTheReadOfHaBridgesPage() {
    assertTrue(ReaderText.valid(text("ha-bridge\n")))
    assertTrue(ReaderText.valid(text("ha-bridge\n", host = "172.16.224.1:8081")))
    assertTrue(ReaderText.valid(text("ha-bridge\n", domain = "NBT-REQ-USB-1", host = usb)))
  }

  @Test fun signsNoOtherRouteOrMethod() {
    for (route in listOf("/v1/companion/event", "/v1/apps", "/v1/pair", "/v1/upload", "/v1/remove", "/v1/reader",
      "/v1/settings/set", "/v1/wake", "/v1/files/data", "/v1/logs/manager", "/v1/crashes/read", "/v1/keys/add")) {
      assertTrue(RequestText.valid(text("ha-bridge\n", route)))
      assertFalse(route, ReaderText.valid(text("ha-bridge\n", route)))
      assertFalse(route, ReaderText.valid(text("ha-bridge\n", route, domain = "NBT-REQ-USB-1", host = usb)))
    }
    assertFalse(ReaderText.valid(text("ha-bridge\n", method = "GET")))
  }

  @Test fun signsNoOtherBody() {
    // The second has the right length: only the digest tells it apart.
    for (body in listOf("manager\n", "ha-bridgf\n", "ha-bridge", "ha-bridge\nx", "")) {
      assertTrue(RequestText.valid(text(body)))
      assertFalse(body, ReaderText.valid(text(body)))
    }
    assertFalse(ReaderText.valid(text("ha-bridge\n").replace("\n10\n", "\n11\n")))
  }

  @Test fun signsNothingThatIsNotARequest() {
    val good = text("ha-bridge\n")
    for (bad in listOf("", "hello", "\n\n\n\n\n\n\n", good.dropLast(1), good + good, "x$good", good.replace("NBT-REQ-1", "NBT-REQ-USB-1"))) {
      assertFalse(ReaderText.valid(bad))
    }
  }

  @Test fun aReaderKeyIsNeverReachedAsAPairingKey() {
    val car = "car-0123456789abcdef"
    assertEquals("nbtmgr-$car", KeyNames.pairing(car))
    assertEquals("nbtmgr-reader-$car", KeyNames.reader(car))
    for (alias in listOf("reader-$car", "nbtmgr-reader-$car", "$car\n", "car-0123456789ABCDEF", "")) {
      assertNull(KeyNames.pairing(alias))
      assertNull(KeyNames.reader(alias))
    }
  }
}
