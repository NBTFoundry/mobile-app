// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Keeps the app running while HA Bridge's values go from the car to the user's Home Assistant and
 * the app is not in front: a `connectedDevice` foreground service with a notification and its
 * Stop. The work stays in JavaScript (src/car/haBackground.ts); a headless task keeps its timers
 * going. Started by the app on screen only, never restarted by Android: without the app's
 * JavaScript it ends itself.
 */
class ForwardService : HeadlessJsTaskService() {
  private var working = false
  /** The app ended it: nothing to tell it. */
  @Volatile private var asked = false

  override fun onCreate() {
    super.onCreate()
    current = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action != START || !begin()) end()
    return START_NOT_STICKY
  }

  private fun begin(): Boolean {
    val shown = notice ?: return false
    if (reactContext == null) return false
    try {
      startForeground(ID, notification(this, shown), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    } catch (e: RuntimeException) {
      // The app left the screen before the service began, or Android refuses the type.
      return false
    }
    if (!working) {
      working = true
      startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), 0, true))
    }
    return true
  }

  private fun end() {
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    super.onDestroy()
    if (current === this) current = null
    if (!asked) onEnded?.invoke()
  }

  companion object {
    /** The name src/car/haBackgroundHost.ts registers. */
    const val TASK = "NbtForward"
    private const val START = "net.cornera.nbtmgr.carlink.FORWARD_START"
    private const val STOP = "net.cornera.nbtmgr.carlink.FORWARD_STOP"
    private const val CHANNEL = "home-assistant"
    private const val ID = 4201

    @Volatile private var current: ForwardService? = null
    @Volatile private var notice: ForwardNotice? = null
    /** Told when it ended without the app asking: Stop on the notification, or Android. */
    @Volatile var onEnded: (() -> Unit)? = null

    /** The app's notifications, and this one's channel, are not turned off. */
    fun allowed(context: Context): Boolean {
      val manager = context.getSystemService(NotificationManager::class.java)
      return manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** False when it may not start now (ForwardNotice.mayStart). */
    fun start(context: Context, shown: ForwardNotice): Boolean {
      val state = ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }
      if (!ForwardNotice.mayStart(state.importance, allowed(context))) return false
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, shown.title, NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
      notice = shown
      return try {
        // Not startForegroundService: Android refuses this one unless the app is on screen.
        context.startService(Intent(context, ForwardService::class.java).setAction(START)) != null
      } catch (e: RuntimeException) {
        false
      }
    }

    fun show(context: Context, text: String) {
      val shown = notice?.withText(text) ?: return
      notice = shown
      if (current?.working != true) return
      context.getSystemService(NotificationManager::class.java).notify(ID, notification(context, shown))
    }

    fun stop(context: Context) {
      current?.asked = true
      notice = null
      context.stopService(Intent(context, ForwardService::class.java))
    }

    private fun notification(context: Context, shown: ForwardNotice): Notification {
      val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      val stop = PendingIntent.getService(context, 0, Intent(context, ForwardService::class.java).setAction(STOP), flags)
      val builder = Notification.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.nbt_forward)
        .setContentTitle(shown.title)
        .setContentText(shown.text)
        .setStyle(Notification.BigTextStyle().bigText(shown.text))
        .setCategory(Notification.CATEGORY_SERVICE)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .addAction(Notification.Action.Builder(null as Icon?, shown.stop, stop).build())
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        builder.setContentIntent(PendingIntent.getActivity(context, 0, it, flags))
      }
      if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      return builder.build()
    }
  }
}
