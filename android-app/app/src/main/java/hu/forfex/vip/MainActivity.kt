package hu.forfex.vip

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cachedFcmToken: String = ""
    private var lastBackPressMs: Long = 0L

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            fetchAndPushFcmToken()
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = filePathCallback
        filePathCallback = null
        if (cb == null) return@registerForActivityResult
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        cb.onReceiveValue(uris)
    }

    private val tokenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val tk = intent?.getStringExtra("token") ?: return
            if (tk.isNotEmpty()) {
                cachedFcmToken = tk
                deliverTokenToJs(tk)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        ForfexMessagingService.ensureChannel(this)

        val prefs = getSharedPreferences(ForfexMessagingService.PREFS_NAME, Context.MODE_PRIVATE)
        cachedFcmToken = prefs.getString(ForfexMessagingService.KEY_FCM_TOKEN, "") ?: ""

        webView = WebView(this)
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = settings.userAgentString + " ForfexNativeAndroid/1.0.0"

        webView.addJavascriptInterface(ForfexJsBridge(), "ForfexNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // A saját szalon oldalainkat a WebView-ban nyitjuk meg
                if (url.startsWith("https://levipaszi.github.io/szalon-app/")) {
                    return false
                }
                // Telefonhívás, Messenger, Google Naptár stb. -> külső natív app!
                return try {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    startActivity(intent)
                    true
                } catch (_: Exception) {
                    false
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (cachedFcmToken.isNotEmpty()) {
                    deliverTokenToJs(cachedFcmToken)
                }
                fetchAndPushFcmToken()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "image/*"
                    }
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        // Natív Android vissza gomb -> belső JS navigáció, nem zárja be azonnal az appot!
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "(function(){ return typeof window.__forfexNativeBack === 'function' ? window.__forfexNativeBack() : false; })()"
                ) { res ->
                    if (res == "true") return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressMs < 2200) {
                            finish()
                        } else {
                            lastBackPressMs = now
                            Toast.makeText(
                                this@MainActivity,
                                "Nyomd meg még egyszer a Vissza gombot a kilépéshez",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                    }
                }
            }
        })

        // Android 13+ értesítési engedély kérése induláskor
        requestNotifPermissionIfNeeded()
        fetchAndPushFcmToken()

        val initialUrl = extractTargetUrl(intent)
        webView.loadUrl(initialUrl)
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter(ForfexMessagingService.ACTION_NEW_FCM_TOKEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(tokenReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(tokenReceiver, filter)
        }
    }

    override fun onStop() {
        super.onStop()
        try { unregisterReceiver(tokenReceiver) } catch (_: Exception) {}
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val url = extractTargetUrl(intent)
        if (url.isNotEmpty() && ::webView.isInitialized) {
            webView.loadUrl(url)
        }
    }

    private fun extractTargetUrl(intent: Intent?): String {
        val fromExtra = intent?.getStringExtra(ForfexMessagingService.EXTRA_TARGET_URL)
        if (!fromExtra.isNullOrBlank()) return ForfexMessagingService.resolveAppUrl(fromExtra)
        val fromData = intent?.extras?.getString("url")
        if (!fromData.isNullOrBlank()) return ForfexMessagingService.resolveAppUrl(fromData)
        return ForfexMessagingService.defaultUrl()
    }

    private fun requestNotifPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun fetchAndPushFcmToken() {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            if (!task.isSuccessful) return@addOnCompleteListener
            val tk = task.result ?: return@addOnCompleteListener
            if (tk.isNotEmpty()) {
                cachedFcmToken = tk
                getSharedPreferences(ForfexMessagingService.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(ForfexMessagingService.KEY_FCM_TOKEN, tk)
                    .apply()
                deliverTokenToJs(tk)
            }
        }
    }

    private fun deliverTokenToJs(token: String) {
        val escaped = token.replace("\\", "\\\\").replace("'", "\\'")
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "if (typeof window.onForfexNativeFcmToken === 'function') { window.onForfexNativeFcmToken('$escaped'); }",
                    null
                )
            }
        }
    }

    inner class ForfexJsBridge {
        @JavascriptInterface
        fun isNativeAndroid(): Boolean = true

        @JavascriptInterface
        fun getFcmToken(): String = cachedFcmToken

        @JavascriptInterface
        fun getAppVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getAppRole(): String = BuildConfig.APP_ROLE

        @JavascriptInterface
        fun getDeviceModel(): String {
            val man = (Build.MANUFACTURER ?: "").trim()
            val mod = (Build.MODEL ?: "").trim()
            val cleanMan = man.replaceFirstChar { it.uppercase() }
            return if (mod.startsWith(man, ignoreCase = true)) mod else "$cleanMan $mod".trim()
        }

        @JavascriptInterface
        fun hasNotificationPermission(): Boolean {
            return NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled()
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED
                ) {
                    notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else if (!NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled()) {
                    try {
                        val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                            putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        }
                        startActivity(intent)
                    } catch (_: Exception) {}
                } else {
                    fetchAndPushFcmToken()
                }
            }
        }
    }
}
