package hu.forfex.vip

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class ForfexMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_FCM_TOKEN, token)
            .apply()
        val intent = Intent(ACTION_NEW_FCM_TOKEN).apply {
            setPackage(packageName)
            putExtra("token", token)
        }
        sendBroadcast(intent)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val data = remoteMessage.data
        val notif = remoteMessage.notification

        val title = data["title"] ?: notif?.title ?: BuildConfig.APP_TITLE
        val body = data["body"] ?: notif?.body ?: "Új értesítésed érkezett!"
        val targetUrl = resolveAppUrl(data["url"])

        showNativeNotification(this, title, body, targetUrl)
    }

    companion object {
        const val CHANNEL_ID = "forfex_urgent"
        const val PREFS_NAME = "forfex_native_prefs"
        const val KEY_FCM_TOKEN = "native_fcm_token"
        const val ACTION_NEW_FCM_TOKEN = "hu.forfex.NEW_FCM_TOKEN"
        const val EXTRA_TARGET_URL = "target_url"
        const val BASE_APP_URL = "https://levipaszi.github.io/szalon-app/"

        fun defaultUrl(): String = BuildConfig.START_URL

        fun resolveAppUrl(raw: String?): String {
            val trimmed = raw?.trim() ?: ""
            if (trimmed.isEmpty()) return defaultUrl()
            if (trimmed.startsWith("https://")) return trimmed
            if (trimmed.startsWith("./")) return BASE_APP_URL + trimmed.removePrefix("./")
            if (trimmed.startsWith("/")) return "https://levipaszi.github.io$trimmed"
            return BASE_APP_URL + trimmed
        }

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (nm.getNotificationChannel(CHANNEL_ID) != null) return

                val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                val audioAttrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()

                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "${BuildConfig.APP_TITLE} értesítések és üzenetek",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Időpont-emlékeztetők, üzenetek, SOS és villám-időpont jelzések"
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 320, 120, 320, 120, 480)
                    enableLights(true)
                    setShowBadge(true)
                    lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                    setSound(soundUri, audioAttrs)
                }
                nm.createNotificationChannel(ch)
            }
        }

        fun showNativeNotification(context: Context, title: String, body: String, targetUrl: String) {
            ensureChannel(context)

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_TARGET_URL, resolveAppUrl(targetUrl))
            }

            val reqCode = (System.currentTimeMillis() % Int.MAX_VALUE).toInt()
            val pendingIntent = PendingIntent.getActivity(
                context,
                reqCode,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val builder = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setSound(soundUri)
                .setVibrate(longArrayOf(0, 320, 120, 320, 120, 480))
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(reqCode, builder.build())
        }
    }
}
