# Keep JS Bridge methods intact
-keepclassmembers class hu.forfex.vip.MainActivity$ForfexJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
