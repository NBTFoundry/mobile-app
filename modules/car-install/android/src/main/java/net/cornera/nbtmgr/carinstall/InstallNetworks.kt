// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carinstall

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.TetheringInterface
import android.net.TetheringManager
import android.os.Build
import androidx.annotation.RequiresApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.net.Inet4Address
import java.net.NetworkInterface
import kotlin.coroutines.resume

class InstallException(val code: String) : Exception(code)

/**
 * The two networks the installer needs, held while it runs.
 *
 * The car: Android-reported Ethernet sharing, a managed wired network, a
 * shared interface found by name, or the user's Wi-Fi ENET adapter.
 * Android-managed connections are held while the installer uses them.
 * The internet: mobile data, for the SSH activation service. Requesting it
 * keeps mobile data up while the Wi-Fi is connected; without it, enabling SSH
 * fails and everything else still works.
 */
internal class InstallNetworks(private val context: Context) {
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val callbacks = mutableListOf<ConnectivityManager.NetworkCallback>()

  class Held(
    /** Null: the phone's Ethernet sharing, which is no network of Android's. */
    val car: Network?,
    val addresses: List<Pair<String, Int>>,
    val internet: Network?,
    val cable: Boolean,
  )

  private data class CarRoute(
    val network: Network?,
    val addresses: List<Pair<String, Int>>,
    val cable: Boolean,
  )

  suspend fun acquire(policy: InstallNetworkPolicy, detail: (String) -> Unit): Held {
    release()
    try {
      for (source in policy.order) {
        val route = when (source) {
          InstallNetwork.TETHERED -> {
            val names = if (Build.VERSION.SDK_INT >= 36) TetheredEthernet.names(context) else null
            detail(if (names == null) "Ethernet sharing status unavailable."
            else "Android reports ${names.size} shared Ethernet interface(s).")
            names?.let { sharedEthernet(policy, it, detail) }
          }
          InstallNetwork.ETHERNET -> if (ethernetUp()) managedRoute(cable = true, detail) else {
            detail("No managed Ethernet network was visible.")
            null
          }
          InstallNetwork.INTERFACE -> sharedEthernet(policy, null, detail)
          InstallNetwork.WIFI -> managedRoute(cable = false, detail)
        }
        if (route != null) {
          detail("Selected car network: ${source.key}.")
          return Held(route.network, route.addresses, internetNetwork(route.network, route.cable, detail), route.cable)
        }
      }
      throw InstallException("no-wifi")
    } catch (error: Exception) {
      release()
      throw error
    }
  }

  private suspend fun managedRoute(cable: Boolean, detail: (String) -> Unit): CarRoute? {
    val carRequest = NetworkRequest.Builder()
      .addTransportType(if (cable) NetworkCapabilities.TRANSPORT_ETHERNET else NetworkCapabilities.TRANSPORT_WIFI)
      .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .build()
    val car = request(carRequest, WIFI_MS)
    if (car == null) {
      release()
      detail(if (cable) "Managed Ethernet did not become available." else "Wi-Fi did not become available.")
      return null
    }
    val addresses = connectivity.getLinkProperties(car)?.linkAddresses.orEmpty()
      .mapNotNull { link -> (link.address as? Inet4Address)?.hostAddress?.let { it to link.prefixLength } }
    if (addresses.isEmpty()) {
      release()
      detail(if (cable) "Managed Ethernet has no IPv4 address." else "Wi-Fi has no IPv4 address.")
      if (!cable) throw InstallException("no-address")
      return null
    }
    return CarRoute(car, addresses, cable)
  }

  private suspend fun internetNetwork(car: Network?, cable: Boolean, detail: (String) -> Unit): Network? {
    // Over a cable (tethered or managed Ethernet), Wi-Fi is not the car: use
    // any validated internet network (Wi-Fi or cellular) before bringing up
    // cellular on its own. Over Wi-Fi ENET, never touch Wi-Fi for internet.
    val chosen = (if (cable) existingValidatedInternet(car) else null)
      ?: requestCellular(validated = true, VALIDATED_MOBILE_MS)
      ?: requestCellular(validated = false, MOBILE_MS)
    describeInternet(chosen, detail)
    return chosen
  }

  @Suppress("DEPRECATION") // allNetworks: a snapshot is all that is needed here.
  private fun existingValidatedInternet(car: Network?): Network? {
    val candidates = listOfNotNull(connectivity.activeNetwork) + connectivity.allNetworks.toList()
    return candidates.firstOrNull { network ->
      if (network == car) return@firstOrNull false
      val caps = connectivity.getNetworkCapabilities(network) ?: return@firstOrNull false
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
        (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR))
    }
  }

  private suspend fun requestCellular(validated: Boolean, timeoutMs: Int): Network? {
    val builder = NetworkRequest.Builder()
      .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
      .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    if (validated) builder.addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    return request(builder.build(), timeoutMs)
  }

  private fun describeInternet(network: Network?, detail: (String) -> Unit) {
    if (network == null) {
      detail("No internet network was available.")
      return
    }
    val caps = connectivity.getNetworkCapabilities(network)
    val transport = when {
      caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "wifi"
      caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "cellular"
      else -> "other"
    }
    val validated = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
    val dnsCount = connectivity.getLinkProperties(network)?.dnsServers?.size ?: 0
    detail("Selected internet network: $transport (validated=$validated, $dnsCount DNS server(s)).")
  }

  @Suppress("DEPRECATION") // allNetworks: a snapshot is all that is needed here.
  private fun sharedEthernet(
    policy: InstallNetworkPolicy,
    reported: Set<String>?,
    detail: (String) -> Unit,
  ): CarRoute? {
    if (reported?.isEmpty() == true) return null
    val owned = if (reported != null) emptySet() else connectivity.allNetworks
      .mapNotNull { connectivity.getLinkProperties(it)?.interfaceName }
      .toSet()
    val interfaces = try {
      NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
    } catch (e: Exception) {
      detail("Android could not list network interfaces.")
      return null
    }
    val up = interfaces.filter(::isUp)
    val candidates = up.filter { policy.acceptsInterface(it.name, reported, owned) }
    val addresses = candidates.flatMap(::sharedAddresses)
    val source = if (reported == null) "Interface fallback" else "Reported Ethernet sharing"
    detail("$source: ${up.size} active interface(s), ${candidates.size} matched, ${addresses.size} usable IPv4 address(es).")
    return addresses.takeIf { it.isNotEmpty() }?.let { CarRoute(null, it, cable = true) }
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
    const val VALIDATED_MOBILE_MS = 5_000
    const val MOBILE_MS = 8_000
  }
}

@RequiresApi(36)
private object TetheredEthernet {
  // The public callback returns this AOSP type; its named constant is a system API.
  private const val ETHERNET_TYPE = 5

  suspend fun names(context: Context): Set<String>? {
    val tethering = context.getSystemService(TetheringManager::class.java) ?: return null
    val snapshot = CompletableDeferred<Set<String>>()
    val callback = object : TetheringManager.TetheringEventCallback {
      override fun onTetheredInterfacesChanged(interfaces: Set<TetheringInterface>) {
        snapshot.complete(interfaces.filter { it.type == ETHERNET_TYPE }
          .mapTo(mutableSetOf()) { it.getInterface() })
      }
    }
    try {
      tethering.registerTetheringEventCallback({ it.run() }, callback)
    } catch (error: RuntimeException) {
      return null
    }
    return try {
      withTimeoutOrNull(1_000L) { snapshot.await() }
    } finally {
      try {
        tethering.unregisterTetheringEventCallback(callback)
      } catch (error: RuntimeException) {
        // The service may already have removed the callback.
      }
    }
  }
}
