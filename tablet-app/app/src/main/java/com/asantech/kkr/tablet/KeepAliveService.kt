package com.asantech.kkr.tablet

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Keeps the tablet's connection to the till ALIVE even with the
 * screen off / locked (owner, Nov 28: "lock lga b ho to connect
 * rhty hn ... itna mazboot code ho hmara" + "btri ki khair h bsss
 * conenction permanent rhy" — battery is NOT a concern, permanent
 * connection is priority #1):
 *
 *  - A foreground service keeps the app process alive in the
 *    background, so Android does not kill it while locked.
 *  - A partial WakeLock keeps the CPU awake so the probe/retry
 *    timers keep running with the screen off.
 *  - A WifiLock keeps the Wi-Fi radio on in sleep (many tablets
 *    drop Wi-Fi when the screen turns off).
 *
 * The service itself does no networking — MainActivity's probe loop
 * does the connecting. This service only holds the locks. It is
 * START_STICKY: if Android kills it, it comes back by itself.
 */
class KeepAliveService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        startInForeground()
        acquireLocks()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Re-assert foreground + locks on every start (idempotent).
        startInForeground()
        acquireLocks()
        return START_STICKY
    }

    override fun onDestroy() {
        releaseLocks()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startInForeground() {
        val channelId = "kkr_keepalive"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm?.getNotificationChannel(channelId) == null) {
                nm?.createNotificationChannel(
                    NotificationChannel(
                        channelId,
                        "KKR POS connection",
                        NotificationManager.IMPORTANCE_LOW
                    )
                )
            }
        }
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification: Notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle("KKR POS")
            .setContentText("Till se connection on hai")
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(pending)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun acquireLocks() {
        try {
            if (wakeLock?.isHeld != true) {
                val pm = getSystemService(POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "kkr-tablet:keepalive"
                ).apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        } catch (e: Exception) {
            // Never crash the service over a lock.
        }
        try {
            if (wifiLock?.isHeld != true) {
                val wifi = applicationContext.getSystemService(WIFI_SERVICE) as WifiManager
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL
                }
                wifiLock = wifi.createWifiLock(mode, "kkr-tablet:keepalive").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        } catch (e: Exception) {
            // Never crash the service over a lock.
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (e: Exception) {
            // ignore
        }
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (e: Exception) {
            // ignore
        }
    }

    companion object {
        private const val NOTIF_ID = 47474
    }
}
