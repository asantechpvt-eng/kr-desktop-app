package com.asantech.kkr.tablet

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/**
 * Brings the POS back by itself after the tablet reboots or the
 * app is updated (owner, Dec 3 2026: "Kisi soort b connection
 * ni tootna chahe tab ka" — no manual step in any case: no
 * re-scan, no re-login, no app restart by hand).
 *
 *  - BOOT_COMPLETED / QUICKBOOT_POWERON: the tablet was off
 *    (battery, restart). Start the keep-alive service (locks
 *    held again) and open the POS: a full-screen-intent
 *    notification launches MainActivity on devices that allow
 *    it, and a direct start is attempted too (many ROMs allow
 *    it from a boot receiver; strict ones block it silently —
 *    then the notification tap opens the app, still with no
 *    QR and no login: the saved till + cookies persist).
 *  - MY_PACKAGE_REPLACED: an in-app update just installed —
 *    same bring-back, so an update never strands the tablet
 *    on the launcher.
 *
 * Everything is best-effort and wrapped: a failure here must
 * never crash anything; the app still works when opened.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED &&
            action != "android.intent.action.QUICKBOOT_POWERON"
        ) {
            return
        }

        // 1) Keep-alive service back up (WakeLock + WifiLock).
        try {
            val svc = Intent(context, KeepAliveService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svc)
            } else {
                context.startService(svc)
            }
        } catch (e: Exception) {
            // Never let the bring-back crash anything.
        }

        // 2) Full-screen-intent notification: opens the POS by
        //    itself where the device allows it.
        try {
            postOpenNotification(context)
        } catch (e: Exception) {
            // ignore
        }

        // 3) Direct start attempt (works on many ROMs; blocked
        //    silently on strict Android 10+ — harmless either way).
        try {
            val act = Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(act)
        } catch (e: Exception) {
            // ignore
        }
    }

    private fun postOpenNotification(context: Context) {
        val channelId = "kkr_open"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(NotificationManager::class.java)
            if (nm?.getNotificationChannel(channelId) == null) {
                nm?.createNotificationChannel(
                    NotificationChannel(
                        channelId,
                        "KKR POS",
                        NotificationManager.IMPORTANCE_HIGH
                    )
                )
            }
        }
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(
            context, 1, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, channelId)
            .setContentTitle("KKR POS")
            .setContentText("POS khul raha hai…")
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(pending)
            .setFullScreenIntent(pending, true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setAutoCancel(true)
            .build()
        val nm = context.getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIF_ID, notification)
    }

    companion object {
        private const val NOTIF_ID = 47475
    }
}
