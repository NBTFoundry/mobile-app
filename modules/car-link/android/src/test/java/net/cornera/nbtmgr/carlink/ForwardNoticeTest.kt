// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class ForwardNoticeTest {
  private val android = "http://schemas.android.com/apk/res/android"
  private val manifest = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
    .newDocumentBuilder().parse(File("src/main/AndroidManifest.xml")).documentElement

  private fun elements(name: String): List<Element> =
    manifest.getElementsByTagName(name).let { found -> List(found.length) { found.item(it) as Element } }

  @Test fun startsOnlyFromTheAppOnScreenWithItsNotificationShown() {
    assertTrue(ForwardNotice.mayStart(100, true))
    assertFalse(ForwardNotice.mayStart(100, false))
    // A foreground service, visible behind another app, cached.
    for (importance in listOf(125, 200, 400)) assertFalse(ForwardNotice.mayStart(importance, true))
  }

  @Test fun boundsTheTextsShown() {
    val notice = ForwardNotice(" Home\nAssistant ", "x".repeat(5000), "Stop\u0000")
    assertEquals("Home Assistant", notice.title)
    assertEquals(ForwardNotice.MAX, notice.text.length)
    assertEquals("Stop", notice.stop)
    val next = notice.withText("Waiting\tfor My BMW")
    assertEquals(listOf("Home Assistant", "Waiting for My BMW", "Stop"), listOf(next.title, next.text, next.stop))
  }

  @Test fun isAPrivateConnectedDeviceServiceThatNothingElseStarts() {
    val service = elements("service").single()
    assertEquals(ForwardService::class.java.name, service.getAttributeNS(android, "name"))
    assertEquals("connectedDevice", service.getAttributeNS(android, "foregroundServiceType"))
    assertEquals("false", service.getAttributeNS(android, "exported"))
    assertTrue(elements("receiver").isEmpty() && elements("intent-filter").isEmpty())
    val permissions = elements("uses-permission").map { it.getAttributeNS(android, "name").substringAfterLast('.') }
    // Android 14: the type's own permission and one that shows a connected device.
    assertTrue(permissions.containsAll(listOf("FOREGROUND_SERVICE", "FOREGROUND_SERVICE_CONNECTED_DEVICE",
      "CHANGE_NETWORK_STATE", "POST_NOTIFICATIONS", "WAKE_LOCK")))
    assertFalse(permissions.contains("RECEIVE_BOOT_COMPLETED"))
  }
}
