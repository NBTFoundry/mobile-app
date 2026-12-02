// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstallNetworkPolicyTest {
  @Test fun reportedEthernetWinsEvenWhenAndroidTracksTheInterface() {
    val policy = InstallNetworkPolicy(null, null)

    assertEquals(InstallNetwork.TETHERED, policy.order.first())
    assertTrue(policy.acceptsInterface("eth0", setOf("eth0"), setOf("eth0")))
    assertTrue(policy.acceptsInterface("vendor0", setOf("vendor0"), emptySet()))
    assertFalse(policy.acceptsInterface("eth0", emptySet(), emptySet()))
    assertFalse(policy.acceptsInterface("eth0", null, setOf("eth0")))
  }

  @Test fun otaCanChangeTheOrderAndFallbackPrefixes() {
    val policy = InstallNetworkPolicy(listOf("ethernet", "tethered", "interface", "wifi"), listOf("vendor"))

    assertEquals(InstallNetwork.ETHERNET, policy.order.first())
    assertTrue(policy.acceptsInterface("vendor0", null, emptySet()))
    assertFalse(policy.acceptsInterface("eth0", null, emptySet()))
  }

  @Test fun invalidSettingsUseTheEmbeddedPolicy() {
    val policy = InstallNetworkPolicy(listOf("wifi", "wifi", "ethernet", "interface"), listOf(".*"))

    assertEquals(InstallNetwork.entries, policy.order)
    assertTrue(policy.acceptsInterface("usb0", null, emptySet()))
    assertFalse(policy.acceptsInterface("wlan0", null, emptySet()))
  }
}
