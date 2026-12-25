// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink

import android.app.ActivityManager

/** The forward's notification in the app's language, and when its service may start. */
class ForwardNotice(title: String, text: String, stop: String) {
  val title = clean(title)
  val text = clean(text)
  val stop = clean(stop)

  fun withText(text: String) = ForwardNotice(title, text, stop)

  companion object {
    const val MAX = 200

    /** One bounded line: the text carries the car's name and comes from JavaScript. */
    fun clean(text: String): String =
      text.map { if (it.isISOControl()) ' ' else it }.joinToString("").trim().take(MAX)

    /** Only from the app on screen, and only when its notification, which has Stop, can be seen. */
    fun mayStart(importance: Int, notifications: Boolean): Boolean =
      notifications && importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
