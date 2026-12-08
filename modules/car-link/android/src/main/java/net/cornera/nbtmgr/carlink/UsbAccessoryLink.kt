// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.Build
import java.io.FileInputStream
import java.io.FileOutputStream

/** Owns Android accessory permission and descriptor lifetime, never a Wi-Fi Network. */
class UsbAccessoryLink(private val context: Context) {
  private val manager = context.getSystemService(Context.USB_SERVICE) as UsbManager
  private val action = context.packageName + ".USB_PERMISSION"
  @Volatile private var denied = false
  @Volatile private var cancelled = false
  @Volatile private var target: String? = null
  /** The car's accessory came (the activity's intent) or went (this receiver). */
  var onAttached: ((Boolean) -> Unit)? = null
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == action) denied = !intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
      if (intent.action == UsbManager.ACTION_USB_ACCESSORY_DETACHED) {
        cancelled = true; discard(); onAttached?.invoke(false)
      }
    }
  }
  init {
    val filter = IntentFilter(action).apply { addAction(UsbManager.ACTION_USB_ACCESSORY_DETACHED) }
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    else context.registerReceiver(receiver, filter)
  }
  fun supported() = context.packageManager.hasSystemFeature(PackageManager.FEATURE_USB_ACCESSORY)
  /** A car's NBT Manager is on the cable now (permission or not). */
  fun attached() = supported() && manager.accessoryList.orEmpty().any(::ours)
  private fun ours(it: UsbAccessory) = it.manufacturer == "NBTFoundry" && it.model == "Manager" && it.version == "1"
  /** The stream outlives this object (an app reload makes a new one): see [stream]. */
  fun destroy() { close(); context.unregisterReceiver(receiver) }
  /** Ends the session and its request. The stream stays open for the next one (UsbWire). */
  fun close() {
    cancelled = true
    target = null
    wire?.reset()
  }
  /** Closes the stream itself: it failed, or the accessory is gone. */
  private fun discard() {
    val old = wire; wire = null; target = null
    old?.close()
  }
  /** A new handshake on the stream of [host], after the car answered RESET. */
  fun again(host: String): UsbWire {
    val kept = wire ?: throw LinkException("usb-lost")
    if (kept.hello() != host) { close(); throw LinkException("usb-wrong-car") }
    target = host
    return kept
  }
  private fun accessory(): UsbAccessory {
    if (!supported()) throw LinkException("usb-unavailable")
    val matches = manager.accessoryList?.filter(::ours).orEmpty()
    if (matches.size != 1) throw LinkException(if (matches.isEmpty()) "usb-cable" else "usb-busy")
    return matches[0]
  }
  fun open(expected: String?): String {
    if (expected != null && !UsbWire.TARGET.matches(expected)) throw LinkException("not-allowed")
    if (wire?.ready() == true && target != null) {
      if (expected != null && target != expected) throw LinkException("usb-wrong-car")
      return target!!
    }
    target = null; cancelled = false; denied = false
    val kept = wire
    if (kept != null && !kept.isClosed()) {
      // The stream of this plugging in: a new handshake on it, never a second open.
      try {
        val identity = kept.hello()
        if (expected != null && identity != expected) throw LinkException("usb-wrong-car")
        target = identity
        return identity
      } catch (e: LinkException) {
        kept.reset()
        if (!kept.isClosed()) throw e
      }
    }
    discard()
    if ((context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isDeviceLocked) {
      throw LinkException("usb-unlock")
    }
    val accessory = accessory()
    if (!manager.hasPermission(accessory)) {
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
      val result = PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), flags)
      manager.requestPermission(accessory, result)
      val deadline = android.os.SystemClock.elapsedRealtime() + 60_000
      while (!manager.hasPermission(accessory)) {
        if (cancelled) throw LinkException("cancelled")
        if (denied) throw LinkException("usb-permission")
        if (android.os.SystemClock.elapsedRealtime() >= deadline) throw LinkException("timeout")
        Thread.sleep(100)
      }
    }
    if (cancelled) throw LinkException("cancelled")
    val fd = manager.openAccessory(accessory) ?: throw LinkException("usb-lost")
    val channel = UsbWire(FileInputStream(fd.fileDescriptor), FileOutputStream(fd.fileDescriptor),
      disconnect = { try { fd.close() } catch (_: Exception) { } })
    wire = channel
    try {
      val identity = channel.hello()
      if (expected != null && identity != expected) throw LinkException("usb-wrong-car")
      target = identity
      return identity
    } catch (e: Exception) {
      // No answer (App Manager is closed) leaves a stream that works: it waits for the next try.
      if (channel.isClosed()) discard() else channel.reset()
      throw e
    }
  }
  companion object {
    /** The accessory's stream, one for the process: closing it under its blocked read, as a
     * second object would have to, leaves the accessory unusable until the car sends something. */
    @Volatile private var stream: UsbWire? = null
  }
  private var wire: UsbWire?
    get() = stream
    set(value) { stream = value }
  fun channel(host: String): UsbWire {
    if (host != target || !UsbWire.TARGET.matches(host)) throw LinkException("usb-wrong-car")
    return wire ?: throw LinkException("usb-cable")
  }
}
