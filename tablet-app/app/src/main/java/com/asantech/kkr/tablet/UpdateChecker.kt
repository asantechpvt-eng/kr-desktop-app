package com.asantech.kkr.tablet

import android.app.Activity
import android.app.ProgressDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * In-app update (owner, Nov 28: "Tablet app update bhi bna do").
 *
 * The POS itself always comes fresh from the till PC, but the APK
 * shell (discovery, QR scan, keep-alive) only changes with a new
 * APK. This checker asks the update endpoint
 * (https://asanaipos.com/desktop-updates/tablet-latest.json —
 * published by CI for every SIGNED release build) whether a newer
 * versionCode exists; if so it offers the update, downloads the
 * APK into cacheDir/updates/ and hands it to the system installer
 * via FileProvider. Android still asks the user to tap Install —
 * that is a system rule, nothing can bypass it.
 *
 * Zero new dependencies: HttpURLConnection + org.json. The checker
 * must NEVER crash the POS — every path is wrapped, and the
 * automatic (non-manual) check is fully silent on no-update/error.
 */
object UpdateChecker {

    private const val UPDATE_URL = "https://asanaipos.com/desktop-updates/tablet-latest.json"
    private const val AUTHORITY = "com.asantech.kkr.tablet.fileprovider"
    private const val APK_NAME = "kkr-tablet-pos.apk"

    /** Auto-check runs at most once per process. */
    @Volatile
    private var autoChecked = false

    private data class UpdateInfo(
        val version: String,
        val versionCode: Long,
        val url: String,
        val notes: String
    )

    /**
     * Check for a newer APK. manual=true (button tap) reports the
     * result either way; manual=false (app start) only speaks up
     * when an update is actually available.
     */
    fun check(activity: Activity, manual: Boolean) {
        try {
            if (!manual) {
                if (autoChecked) return
                autoChecked = true
            }
            Thread {
                val info = fetchUpdateInfo()
                activity.runOnUiThread {
                    try {
                        if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                        when {
                            info == null -> {
                                if (manual) toast(activity, R.string.update_check_failed)
                            }
                            info.versionCode > currentVersionCode(activity) ->
                                showUpdateDialog(activity, info)
                            manual -> toast(activity, R.string.update_up_to_date)
                        }
                    } catch (e: Exception) {
                        // Never let the update check disturb the POS.
                    }
                }
            }.start()
        } catch (e: Exception) {
            // Never let the update check disturb the POS.
        }
    }

    /** GET tablet-latest.json; null on any network/parse problem. */
    private fun fetchUpdateInfo(): UpdateInfo? {
        return try {
            val conn = URL(UPDATE_URL).openConnection() as HttpURLConnection
            conn.connectTimeout = 10000
            conn.readTimeout = 10000
            conn.requestMethod = "GET"
            conn.instanceFollowRedirects = true
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                conn.disconnect()
                return null
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()
            val json = JSONObject(body)
            val versionCode = json.optLong("versionCode", -1L)
            val url = json.optString("url", "")
            if (versionCode < 0 || url.isEmpty()) return null
            UpdateInfo(
                version = json.optString("version", ""),
                versionCode = versionCode,
                url = url,
                notes = json.optString("notes", "")
            )
        } catch (e: Exception) {
            null
        }
    }

    /** Installed versionCode (longVersionCode on API 28+, legacy field below). */
    @Suppress("DEPRECATION")
    private fun currentVersionCode(activity: Activity): Long {
        return try {
            val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                info.versionCode.toLong()
            }
        } catch (e: Exception) {
            0L
        }
    }

    private fun showUpdateDialog(activity: Activity, info: UpdateInfo) {
        val message = if (info.notes.isNotEmpty()) {
            "Version ${info.version}\n${info.notes}"
        } else {
            "Version ${info.version}"
        }
        AlertDialog.Builder(activity)
            .setTitle(R.string.update_available_title)
            .setMessage(message)
            .setPositiveButton(R.string.update_now) { _, _ -> startUpdate(activity, info) }
            .setNegativeButton(R.string.update_later, null)
            .show()
    }

    /**
     * Android 8+: installing an APK needs the one-time per-app
     * "install unknown apps" permission. If it is not granted yet,
     * explain and open the system settings page for this app; the
     * user grants it once and taps Update again.
     */
    private fun startUpdate(activity: Activity, info: UpdateInfo) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !activity.packageManager.canRequestPackageInstalls()
            ) {
                AlertDialog.Builder(activity)
                    .setTitle(R.string.update_permission_title)
                    .setMessage(R.string.update_permission_message)
                    .setPositiveButton(android.R.string.ok) { _, _ ->
                        try {
                            val intent = Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + activity.packageName)
                            )
                            activity.startActivity(intent)
                        } catch (e: Exception) {
                            // Settings page unavailable — nothing more we can do.
                        }
                    }
                    .setNegativeButton(R.string.update_later, null)
                    .show()
                return
            }
            downloadAndInstall(activity, info)
        } catch (e: Exception) {
            // Never let the update flow crash the POS.
        }
    }

    /** Download the APK to cacheDir/updates/, then open the installer. */
    @Suppress("DEPRECATION")
    private fun downloadAndInstall(activity: Activity, info: UpdateInfo) {
        val progress = ProgressDialog(activity).apply {
            setMessage(activity.getString(R.string.update_downloading))
            setCancelable(false)
            setIndeterminate(true)
        }
        try {
            progress.show()
        } catch (e: Exception) {
            // Dialog could not show — download still proceeds.
        }
        Thread {
            var apkFile: File? = null
            var ok = false
            try {
                val dir = File(activity.cacheDir, "updates")
                if (!dir.exists()) dir.mkdirs()
                val file = File(dir, APK_NAME)
                val conn = URL(info.url).openConnection() as HttpURLConnection
                conn.connectTimeout = 15000
                conn.readTimeout = 60000
                conn.requestMethod = "GET"
                conn.instanceFollowRedirects = true
                if (conn.responseCode == HttpURLConnection.HTTP_OK) {
                    conn.inputStream.use { input ->
                        FileOutputStream(file).use { output -> input.copyTo(output) }
                    }
                    apkFile = file
                    ok = file.length() > 0
                }
                conn.disconnect()
            } catch (e: Exception) {
                ok = false
            }
            activity.runOnUiThread {
                try {
                    progress.dismiss()
                } catch (e: Exception) {
                    // ignore
                }
                try {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    val file = apkFile
                    if (ok && file != null) {
                        val uri = FileProvider.getUriForFile(activity, AUTHORITY, file)
                        val intent = Intent(Intent.ACTION_VIEW)
                            .setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(
                                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                    Intent.FLAG_ACTIVITY_NEW_TASK
                            )
                        activity.startActivity(intent)
                    } else {
                        toast(activity, R.string.update_download_failed)
                    }
                } catch (e: Exception) {
                    // Never let the update flow crash the POS.
                }
            }
        }.start()
    }

    private fun toast(activity: Activity, resId: Int) {
        try {
            Toast.makeText(activity, resId, Toast.LENGTH_LONG).show()
        } catch (e: Exception) {
            // ignore
        }
    }
}
