// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.suspendCancellableCoroutine
import java.net.Inet4Address
import java.net.NetworkInterface
import kotlin.coroutines.resume

class InstallException(val code: String) : Exception(code)

/**
 * The two networks the installer needs, held while it runs.
 *
 * The car, in this order:
 * - the ENET cable on a USB Ethernet adapter, as a wired network of Android's
 *   (only if something on the cable gives addresses);
 * - the same cable with the phone's Ethernet sharing (tethering) on: the car
 *   has no DHCP server and Android takes no link-local address, so the phone
 *   serves the addresses and the car's modules take theirs from it. Android
 *   holds no network for it: `car` is null and the core's sockets follow the
 *   routing table, which reaches the shared subnet;
 * - else the Wi-Fi the phone is on, which the user joined in Android's Wi-Fi
 *   settings (the Wi-Fi ENET adapter's).
 * Requested without the internet capability, since the car offers none, and
 * held so Android keeps it.
 * The internet: mobile data, for the SSH activation service. Requesting it
 * keeps mobile data up while the Wi-Fi is connected; without it, enabling SSH
 * fails and everything else still works.
 */
class InstallNetworks(context: Context) {
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val callbacks = mutableListOf<ConnectivityManager.NetworkCallback>()

  class Held(
    /** Null: the phone's Ethernet sharing, which is no network of Android's. */
    val car: Network?,
    val addresses: List<Pair<String, Int>>,
    val internet: Network?,
    val cable: Boolean,
  )

  suspend fun acquire(): Held {
    release()
    val cable = ethernetUp()
    if (!cable) {
      val shared = sharedEthernet()
      if (shared.isNotEmpty()) return Held(null, shared, mobileData(), cable = true)
    }
    val carRequest = NetworkRequest.Builder()
      .addTransportType(if (cable) NetworkCapabilities.TRANSPORT_ETHERNET else NetworkCapabilities.TRANSPORT_WIFI)
      .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .build()
    val car = request(carRequest, WIFI_MS) ?: throw InstallException("no-wifi")
    val addresses = connectivity.getLinkProperties(car)?.linkAddresses.orEmpty()
      .mapNotNull { link -> (link.address as? Inet4Address)?.hostAddress?.let { it to link.prefixLength } }
    if (addresses.isEmpty()) {
      release()
      throw InstallException("no-address")
    }
    return Held(car, addresses, mobileData(), cable)
  }

  private suspend fun mobileData(): Network? {
    val mobile = NetworkRequest.Builder()
      .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
      .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .build()
    return request(mobile, MOBILE_MS)
  }

  /**
   * The IPv4 addresses of an Ethernet interface the phone shares (tethering):
   * up, named `eth*` as USB Ethernet adapters are, and carrying none of
   * Android's networks (a wired network of Android's is `ethernetUp`).
   */
  @Suppress("DEPRECATION") // allNetworks: a snapshot is all that is needed here.
  private fun sharedEthernet(): List<Pair<String, Int>> {
    val owned = connectivity.allNetworks
      .mapNotNull { connectivity.getLinkProperties(it)?.interfaceName }
      .toSet()
    val interfaces = try {
      NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
    } catch (e: Exception) {
      emptyList()
    }
    return interfaces
      .filter { it.name.startsWith("eth") && it.name !in owned && isUp(it) }
      .flatMap { sharedAddresses(it) }
  }

  private fun isUp(iface: NetworkInterface): Boolean =
    try {
      iface.isUp && !iface.isLoopback
    } catch (e: Exception) {
      false
    }

  private fun sharedAddresses(iface: NetworkInterface): List<Pair<String, Int>> =
    iface.interfaceAddresses.mapNotNull { link ->
      val ip = link.address as? Inet4Address ?: return@mapNotNull null
      val prefix = link.networkPrefixLength.toInt()
      if (prefix !in 8..30) return@mapNotNull null
      ip.hostAddress?.let { it to prefix }
    }

  /** Whether a wired network is up now: a USB Ethernet adapter with an address. */
  @Suppress("DEPRECATION") // allNetworks: a snapshot is all that is needed here.
  private fun ethernetUp(): Boolean = connectivity.allNetworks.any { network ->
    connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
  }

  private suspend fun request(request: NetworkRequest, timeoutMs: Int): Network? =
    suspendCancellableCoroutine { continuation ->
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          if (continuation.isActive) continuation.resume(network)
        }

        override fun onUnavailable() {
          if (continuation.isActive) continuation.resume(null)
        }
      }
      synchronized(callbacks) { callbacks += callback }
      try {
        connectivity.requestNetwork(request, callback, timeoutMs)
      } catch (e: RuntimeException) {
        // SecurityException included: no network rather than a native error.
        if (continuation.isActive) continuation.resume(null)
      }
    }

  fun release() {
    val held = synchronized(callbacks) { callbacks.toList().also { callbacks.clear() } }
    for (callback in held) {
      try {
        connectivity.unregisterNetworkCallback(callback)
      } catch (e: IllegalArgumentException) {
        // Never registered, or already released.
      }
    }
  }

  companion object {
    const val WIFI_MS = 5_000
    const val MOBILE_MS = 8_000
  }
}
