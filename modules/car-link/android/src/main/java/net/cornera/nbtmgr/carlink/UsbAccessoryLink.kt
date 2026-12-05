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
import android.os.ParcelFileDescriptor
import java.io.FileInputStream
import java.io.FileOutputStream

/** Owns Android accessory permission and descriptor lifetime, never a Wi-Fi Network. */
class UsbAccessoryLink(private val context: Context) {
  private val manager = context.getSystemService(Context.USB_SERVICE) as UsbManager
  private val action = context.packageName + ".USB_PERMISSION"
  @Volatile private var denied = false
  @Volatile private var cancelled = false
  @Volatile private var descriptor: ParcelFileDescriptor? = null
  @Volatile private var wire: UsbWire? = null
  @Volatile private var target: String? = null
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == action) denied = !intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
      if (intent.action == UsbManager.ACTION_USB_ACCESSORY_DETACHED) close()
    }
  }
  init {
    val filter = IntentFilter(action).apply { addAction(UsbManager.ACTION_USB_ACCESSORY_DETACHED) }
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    else context.registerReceiver(receiver, filter)
  }
  fun supported() = context.packageManager.hasSystemFeature(PackageManager.FEATURE_USB_ACCESSORY)
  fun destroy() { close(); context.unregisterReceiver(receiver) }
  fun close() {
    cancelled = true
    val old = wire; wire = null; target = null
    old?.close()
    val fd = descriptor; descriptor = null
    try { fd?.close() } catch (_: Exception) { }
  }
  private fun accessory(): UsbAccessory {
    if (!supported()) throw LinkException("usb-unavailable")
    val matches = manager.accessoryList?.filter {
      it.manufacturer == "NBTFoundry" && it.model == "Manager" && it.version == "1"
    }.orEmpty()
    if (matches.size != 1) throw LinkException(if (matches.isEmpty()) "usb-cable" else "usb-busy")
    return matches[0]
  }
  fun open(expected: String?): String {
    if (expected != null && !UsbWire.TARGET.matches(expected)) throw LinkException("not-allowed")
    if (wire?.isClosed() == false && target != null) {
      if (expected != null && target != expected) throw LinkException("usb-wrong-car")
      return target!!
    }
    close(); cancelled = false; denied = false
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
    descriptor = fd
    try {
      val channel = UsbWire(FileInputStream(fd.fileDescriptor), FileOutputStream(fd.fileDescriptor),
        disconnect = { try { fd.close() } catch (_: Exception) { } })
      wire = channel
      val identity = channel.hello()
      if (expected != null && identity != expected) throw LinkException("usb-wrong-car")
      target = identity
      return identity
    } catch (e: Exception) { close(); throw e }
  }
  fun channel(host: String): UsbWire {
    if (host != target || !UsbWire.TARGET.matches(host)) throw LinkException("usb-wrong-car")
    return wire ?: throw LinkException("usb-cable")
  }
}
