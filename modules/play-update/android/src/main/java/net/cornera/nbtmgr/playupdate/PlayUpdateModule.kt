// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.playupdate

import android.app.Activity
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Google Play In-App Updates: whether Google Play would install a newer build of this app on this
 * phone now (Play knows the phone's testing track and whether a build passed review; the catalog
 * does not), and Play's own update screen. Asked of the Play Store app on the phone. Answers are
 * fixed values: Play's errors are never passed on.
 */
class PlayUpdateModule : Module() {
  private var manager: AppUpdateManager? = null

  private fun manager(): AppUpdateManager? {
    manager?.let { return it }
    val context = appContext.reactContext ?: return null
    return AppUpdateManagerFactory.create(context).also { manager = it }
  }

  override fun definition() = ModuleDefinition {
    Name("PlayUpdate")

    /**
     * {state, build}: "available" (Play would install `build` now), "started" (an update this app
     * started is still running), "none", or "unknown" (Play could not answer: the app did not come
     * from Play, or the phone has no Play Store).
     */
    AsyncFunction("check") { promise: Promise ->
      val updates = manager() ?: return@AsyncFunction promise.resolve(answer("unknown", 0))
      updates.appUpdateInfo
        .addOnSuccessListener { info -> promise.resolve(describe(info)) }
        .addOnFailureListener { promise.resolve(answer("unknown", 0)) }
    }

    /** Play's full-screen update, which installs and restarts the app: "started", "cancelled",
     * "unavailable" (nothing Play would install this way now) or "failed". */
    AsyncFunction("start") { promise: Promise ->
      val updates = manager()
      val activity = appContext.currentActivity
      if (updates == null || activity == null) return@AsyncFunction promise.resolve("failed")
      updates.appUpdateInfo
        .addOnSuccessListener { info -> start(updates, info, activity, promise) }
        .addOnFailureListener { promise.resolve("failed") }
    }
  }

  private fun start(updates: AppUpdateManager, info: AppUpdateInfo, activity: Activity, promise: Promise) {
    val availability = info.updateAvailability()
    val resumed = availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
    if (!resumed && (availability != UpdateAvailability.UPDATE_AVAILABLE ||
        !info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))) {
      promise.resolve("unavailable")
      return
    }
    try {
      updates.startUpdateFlow(info, activity, AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build())
        .addOnSuccessListener { code ->
          promise.resolve(when (code) {
            Activity.RESULT_OK -> "started"
            Activity.RESULT_CANCELED -> "cancelled"
            else -> "failed"
          })
        }
        .addOnFailureListener { promise.resolve("failed") }
    } catch (_: Exception) {
      promise.resolve("failed")
    }
  }

  private fun describe(info: AppUpdateInfo): Map<String, Any> = when (info.updateAvailability()) {
    UpdateAvailability.UPDATE_AVAILABLE -> answer("available", info.availableVersionCode())
    UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS -> answer("started", info.availableVersionCode())
    UpdateAvailability.UPDATE_NOT_AVAILABLE -> answer("none", 0)
    else -> answer("unknown", 0)
  }

  private fun answer(state: String, build: Int): Map<String, Any> = mapOf("state" to state, "build" to build)
}
