package dev.gamecenter.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Thin shell around the GameCenter web app. The app loads the Sites origin so
 * catalogue, rooms and matches stay in one origin (required for realtime
 * tickets). A shared play link opens in the app, so an app player joins the
 * same room as a browser player.
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private var customView: View? = null
    private var customCallback: WebChromeClient.CustomViewCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0d1117"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportMultipleWindows(false)
            webChromeClient = object : WebChromeClient() {
                // The page full screen button asks for this view.
                override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                    if (customView != null) {
                        callback.onCustomViewHidden()
                        return
                    }
                    customView = view
                    customCallback = callback
                    (window.decorView as ViewGroup).addView(
                        view,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    goImmersive(true)
                }

                override fun onHideCustomView() = exitCustomView()

                // Voice chat needs the microphone. Video is refused.
                override fun onPermissionRequest(request: PermissionRequest) {
                    val audio = request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                    if (audio.isEmpty()) request.deny() else request.grant(audio.toTypedArray())
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url
                    if (url.host == Uri.parse(BuildConfig.SITE_URL).host) return false
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                    return true
                }
            }
            if (savedInstanceState == null) loadUrl(startUrl(intent))
        }

        setContentView(web)
    }

    // A room link from a browser player opens the play page inside the app.
    private fun startUrl(intent: Intent?): String {
        val data = intent?.data
        return if (data != null && data.host == Uri.parse(BuildConfig.SITE_URL).host) {
            data.toString()
        } else {
            BuildConfig.SITE_URL
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val data = intent.data
        if (data != null && data.host == Uri.parse(BuildConfig.SITE_URL).host) {
            web.loadUrl(data.toString())
        }
    }

    private fun exitCustomView() {
        customView?.let { (window.decorView as ViewGroup).removeView(it) }
        customView = null
        customCallback?.onCustomViewHidden()
        customCallback = null
        goImmersive(false)
    }

    private fun goImmersive(on: Boolean) {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = if (on) {
            View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        } else {
            View.SYSTEM_UI_FLAG_VISIBLE
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (customView != null) {
            exitCustomView()
            return
        }
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onRestoreInstanceState(savedInstanceState: Bundle) {
        super.onRestoreInstanceState(savedInstanceState)
        web.restoreState(savedInstanceState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
