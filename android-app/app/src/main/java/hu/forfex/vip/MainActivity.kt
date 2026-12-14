package hu.forfex.vip

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.CalendarContract
import android.provider.MediaStore
import android.provider.Settings
import android.text.InputType
import android.util.Base64
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.google.firebase.messaging.FirebaseMessaging
import java.io.File

class ForfexWebView(context: Context) : WebView(context) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val ic = super.onCreateInputConnection(outAttrs) ?: return null
        val isPassword = (outAttrs.inputType and InputType.TYPE_TEXT_VARIATION_PASSWORD) != 0 ||
            (outAttrs.inputType and InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD) != 0
        val isText = (outAttrs.inputType and InputType.TYPE_MASK_CLASS) == InputType.TYPE_CLASS_TEXT
        if (isText && !isPassword) {
            // Samsung Keyboard ékezetes betűk (á, é, í, ó, ö, ő, ú, ü, ű) biztos működéséhez
            // ne kényszerítsük ki a TYPE_TEXT_FLAG_NO_SUGGESTIONS tiltást!
            outAttrs.inputType = outAttrs.inputType and InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS.inv()
        }
        return ic
    }
}

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cachedFcmToken: String = ""
    private var lastBackPressMs: Long = 0L
    private var assetRetryDone: Boolean = false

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

    private val batteryOptLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        deliverBatteryStatusToJs(isIgnoringBatteryOptimizations())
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

        webView = ForfexWebView(this)
        webView.isFocusable = true
        webView.isFocusableInTouchMode = true
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        settings.defaultTextEncodingName = "UTF-8"
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = settings.userAgentString + " ForfexNativeAndroid/" + BuildConfig.VERSION_NAME

        webView.addJavascriptInterface(ForfexJsBridge(), "ForfexNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // A saját szalon oldalainkat a WebView-ban nyitjuk meg
                if (url.startsWith("https://levipaszi.github.io/szalon-app/")) {
                    return false
                }
                // Telefonhívás, Messenger, Google Naptár, GitHub APK letöltés stb. -> külső natív app!
                return try {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    startActivity(intent)
                    true
                } catch (_: Exception) {
                    false
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                val reqUrl = request?.url?.toString() ?: return
                if (!assetRetryDone &&
                    reqUrl.startsWith("https://levipaszi.github.io/szalon-app/") &&
                    (reqUrl.contains(".css") || reqUrl.contains(".js"))
                ) {
                    assetRetryDone = true
                    runOnUiThread {
                        try {
                            view?.clearCache(true)
                            view?.reload()
                        } catch (_: Exception) {}
                    }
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

    override fun onResume() {
        super.onResume()
        deliverBatteryStatusToJs(isIgnoringBatteryOptimizations())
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

    private fun canUseBiometrics(): Boolean {
        return try {
            val bm = BiometricManager.from(this)
            val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.BIOMETRIC_WEAK
            bm.canAuthenticate(authenticators) == BiometricManager.BIOMETRIC_SUCCESS
        } catch (_: Exception) {
            false
        }
    }

    private fun launchBiometricPrompt(title: String, subtitle: String) {
        runOnUiThread {
            try {
                val executor = ContextCompat.getMainExecutor(this)
                val callback = object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        super.onAuthenticationSucceeded(result)
                        deliverBiometricResultToJs(true, "")
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        super.onAuthenticationError(errorCode, errString)
                        deliverBiometricResultToJs(false, errString.toString())
                    }

                    override fun onAuthenticationFailed() {
                        super.onAuthenticationFailed()
                    }
                }
                val prompt = BiometricPrompt(this, executor, callback)
                val info = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title.ifBlank { "Forfex Admin belépés" })
                    .setSubtitle(subtitle.ifBlank { "Használd az ujjlenyomatodat vagy arcfelismerésedet" })
                    .setNegativeButtonText("PIN-kód használata")
                    .setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_STRONG or
                            BiometricManager.Authenticators.BIOMETRIC_WEAK
                    )
                    .build()
                prompt.authenticate(info)
            } catch (e: Exception) {
                deliverBiometricResultToJs(false, e.message ?: "Biometrikus hiba")
            }
        }
    }

    private fun isIgnoringBatteryOptimizations(): Boolean {
        return try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm?.isIgnoringBatteryOptimizations(packageName) ?: true
        } catch (_: Exception) {
            true
        }
    }

    @SuppressLint("BatteryLife")
    private fun requestIgnoreBatteryOptimizations() {
        runOnUiThread {
            if (isIgnoringBatteryOptimizations()) {
                deliverBatteryStatusToJs(true)
                return@runOnUiThread
            }
            try {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                batteryOptLauncher.launch(intent)
            } catch (_: Exception) {
                try {
                    val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                    batteryOptLauncher.launch(fallback)
                } catch (_: Exception) {
                    try {
                        val appDetails = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                            data = Uri.parse("package:$packageName")
                        }
                        batteryOptLauncher.launch(appDetails)
                    } catch (_: Exception) {}
                }
            }
        }
    }

    private fun deliverBatteryStatusToJs(ignored: Boolean) {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "if (typeof window.__forfexBatteryStatusChanged === 'function') { window.__forfexBatteryStatusChanged($ignored); }",
                    null
                )
            }
        }
    }

    private fun deliverBiometricResultToJs(ok: Boolean, message: String) {
        val escaped = message
            .replace("\\", "\\\\")
            .replace("'", "\\'")
            .replace("\n", " ")
            .replace("\r", " ")
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "if (typeof window.__forfexBiometricResult === 'function') { window.__forfexBiometricResult($ok, '$escaped'); }",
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
        fun getAppVersionCode(): Int = BuildConfig.VERSION_CODE

        @JavascriptInterface
        fun isBatteryOptimizationIgnored(): Boolean = isIgnoringBatteryOptimizations()

        @JavascriptInterface
        fun requestIgnoreBatteryOptimization() {
            requestIgnoreBatteryOptimizations()
        }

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
        fun isBiometricAvailable(): Boolean = canUseBiometrics()

        @JavascriptInterface
        fun authenticateBiometric(title: String, subtitle: String) {
            launchBiometricPrompt(title, subtitle)
        }

        @JavascriptInterface
        fun addToCalendar(title: String, description: String, startMs: Long, endMs: Long): Boolean {
            return try {
                val intent = Intent(Intent.ACTION_INSERT).apply {
                    data = CalendarContract.Events.CONTENT_URI
                    putExtra(CalendarContract.Events.TITLE, title)
                    putExtra(CalendarContract.Events.DESCRIPTION, description)
                    putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMs)
                    putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMs)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun openIcsInCalendar(icsContent: String, filename: String): Boolean {
            return try {
                val calDir = File(cacheDir, "calendar")
                if (!calDir.exists()) calDir.mkdirs()
                val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "forfex-idopontok.ics" }
                val file = File(calDir, safeName)
                file.writeText(icsContent, Charsets.UTF_8)

                val uri = FileProvider.getUriForFile(
                    this@MainActivity,
                    "${packageName}.fileprovider",
                    file
                )
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "text/calendar")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun saveImageToGallery(dataUrl: String, filename: String): Boolean {
            return try {
                val commaIdx = dataUrl.indexOf(',')
                val header = if (commaIdx > 0) dataUrl.substring(0, commaIdx) else ""
                val b64 = if (commaIdx > 0) dataUrl.substring(commaIdx + 1) else dataUrl
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                val isPng = header.contains("image/png", ignoreCase = true) || filename.endsWith(".png", ignoreCase = true)
                val mime = if (isPng) "image/png" else "image/jpeg"
                val ext = if (isPng) ".png" else ".jpg"
                var safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "forfex-foto$ext" }
                if (!safeName.endsWith(".png", ignoreCase = true) && !safeName.endsWith(".jpg", ignoreCase = true) && !safeName.endsWith(".jpeg", ignoreCase = true)) {
                    safeName += ext
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
                        put(MediaStore.Images.Media.MIME_TYPE, mime)
                        put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Forfex")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val resolver = contentResolver
                    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
                    resolver.openOutputStream(uri)?.use { os ->
                        os.write(bytes)
                        os.flush()
                    } ?: return false
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    true
                } else {
                    val dir = File(cacheDir, "calendar")
                    if (!dir.exists()) dir.mkdirs()
                    val file = File(dir, safeName)
                    file.writeBytes(bytes)
                    val uri = FileProvider.getUriForFile(this@MainActivity, "${packageName}.fileprovider", file)
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(shareIntent, "Kép mentése / megosztása").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    true
                }
            } catch (_: Exception) {
                false
            }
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
