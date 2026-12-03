// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

internal enum class InstallNetwork(val key: String) {
  TETHERED("tethered"),
  ETHERNET("ethernet"),
  INTERFACE("interface"),
  WIFI("wifi"),
}

internal class InstallNetworkPolicy(order: List<String>?, prefixes: List<String>?) {
  val order: List<InstallNetwork> = if (order?.size == defaultOrder.size) {
    val selected = order.mapNotNull { key -> defaultOrder.find { it.key == key } }
    selected.takeIf { it.toSet().size == defaultOrder.size } ?: defaultOrder
  } else defaultOrder

  private val prefixes = prefixes?.takeIf {
    it.size in 1..16 && it.all(interfacePrefix::matches)
  } ?: listOf("eth", "usb", "rndis", "en")

  fun acceptsInterface(name: String, reported: Set<String>?, owned: Set<String>): Boolean =
    if (reported != null) name in reported
    else name !in owned && prefixes.any { name.startsWith(it, ignoreCase = true) }

  companion object {
    private val defaultOrder = InstallNetwork.entries
    private val interfacePrefix = Regex("[a-z][a-z0-9_-]{0,15}")
  }
}
