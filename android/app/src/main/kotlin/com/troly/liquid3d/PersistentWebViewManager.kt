package com.troly.liquid3d

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Looper
import android.os.Message
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class WebAccountStatus(
    val id: String,
    val name: String,
    val domain: String,
    val loginUrl: String,
    val loggedIn: Boolean,
    val hasAnyCookie: Boolean,
    val cookieCount: Int,
)

/**
 * Single Shared Persistent Native WebView + Single Shared CookieManager across the entire app.
 *
 * Responsibilities:
 * - Reuse ONE native WebView instance across tab switches & resume without losing login/session.
 * - Configure Chrome Mobile User-Agent (no "; wv)" token) so Google/YouTube/Gmail/Maps allow sign-in.
 * - Enable CookieManager + third-party cookies + DOM storage + DB + LOAD_DEFAULT cache.
 * - Flush cookies after login/page navigation and in onPause/onStop/onDestroy.
 * - NEVER clear cookies/storage/cache automatically; only clear on explicit "Đăng xuất tất cả".
 * - Support real OAuth popups (window.open / WebViewTransport) in an interactive overlay Dialog.
 */
object PersistentWebViewManager {
    private const val PREFS_WEB_SESSIONS = "troly_web_sessions"
    private const val KEY_VISITED_ORIGINS = "visited_origins"
    private const val KEY_LAST_URL = "last_web_url"

    private const val FALLBACK_CHROME_UA =
        "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private var sharedWebView: WebView? = null
    private var contextWrapper: MutableContextWrapper? = null
    private var containerLayout: FrameLayout? = null
    private var progressBar: ProgressBar? = null
    private var activeActivityRef: WeakReference<MainActivity>? = null
    private var popupDialog: Dialog? = null
    private var lastLoadedUrl: String = ""
    private var isVisibleFlag: Boolean = false

    private data class TrackedServiceSpec(
        val id: String,
        val name: String,
        val domain: String,
        val checkUrls: List<String>,
        val loginUrl: String,
        val authCookieKeys: Set<String>,
    )

    private val CORE_SERVICES = listOf(
        TrackedServiceSpec(
            id = "google",
            name = "Google",
            domain = "accounts.google.com",
            checkUrls = listOf("https://accounts.google.com", "https://www.google.com"),
            loginUrl = "https://accounts.google.com/ServiceLogin?hl=vi",
            authCookieKeys = setOf(
                "SID", "HSID", "SSID", "APISID", "SAPISID",
                "__Secure-1PSID", "__Secure-3PSID", "LSID", "OSID"
            ),
        ),
        TrackedServiceSpec(
            id = "youtube",
            name = "YouTube",
            domain = "youtube.com",
            checkUrls = listOf("https://www.youtube.com", "https://m.youtube.com", "https://accounts.google.com"),
            loginUrl = "https://accounts.google.com/ServiceLogin?service=youtube&hl=vi&continue=https://m.youtube.com/",
            authCookieKeys = setOf(
                "LOGIN_INFO", "SID", "HSID", "SSID", "__Secure-1PSID", "__Secure-3PSID"
            ),
        ),
        TrackedServiceSpec(
            id = "gmail",
            name = "Gmail",
            domain = "mail.google.com",
            checkUrls = listOf("https://mail.google.com", "https://accounts.google.com"),
            loginUrl = "https://mail.google.com/",
            authCookieKeys = setOf(
                "GMAIL_AT", "SID", "HSID", "SSID", "__Secure-1PSID", "__Secure-3PSID", "OSID"
            ),
        ),
        TrackedServiceSpec(
            id = "maps",
            name = "Google Maps",
            domain = "maps.google.com",
            checkUrls = listOf("https://www.google.com/maps", "https://maps.google.com", "https://accounts.google.com"),
            loginUrl = "https://www.google.com/maps",
            authCookieKeys = setOf(
                "SID", "HSID", "SSID", "__Secure-1PSID", "__Secure-3PSID"
            ),
        ),
        TrackedServiceSpec(
            id = "facebook",
            name = "Facebook",
            domain = "facebook.com",
            checkUrls = listOf("https://www.facebook.com", "https://m.facebook.com"),
            loginUrl = "https://m.facebook.com/login/",
            authCookieKeys = setOf("c_user", "xs"),
        ),
        TrackedServiceSpec(
            id = "shopee",
            name = "Shopee",
            domain = "shopee.vn",
            checkUrls = listOf("https://shopee.vn", "https://mall.shopee.vn"),
            loginUrl = "https://shopee.vn/buyer/login",
            authCookieKeys = setOf("SPC_EC", "SPC_U", "SPC_ST", "SPC_R_T_ID"),
        ),
        TrackedServiceSpec(
            id = "lazada",
            name = "Lazada",
            domain = "lazada.vn",
            checkUrls = listOf("https://www.lazada.vn", "https://member.lazada.vn"),
            loginUrl = "https://member.lazada.vn/user/login",
            authCookieKeys = setOf("lzd_sid", "lzd_uid", "_tb_token_", "cookie2", "tracknick"),
        ),
        TrackedServiceSpec(
            id = "tiktok",
            name = "TikTok",
            domain = "tiktok.com",
            checkUrls = listOf("https://www.tiktok.com", "https://m.tiktok.com"),
            loginUrl = "https://www.tiktok.com/login",
            authCookieKeys = setOf("sessionid", "sessionid_ss", "sid_tt", "uid_tt"),
        ),
    )

    @JvmStatic
    fun buildChromeUserAgent(context: Context): String {
        return try {
            val raw = WebSettings.getDefaultUserAgent(context) ?: ""
            val cleaned = raw
                .replace("; wv)", ")")
                .replace("; wv;", ";")
                .replace(Regex("""\s+Version/\d+(?:\.\d+)*"""), "")
                .replace(Regex("""\s+wv\b"""), "")
                .trim()
            if (cleaned.contains("Chrome/")) cleaned else FALLBACK_CHROME_UA
        } catch (_: Throwable) {
            FALLBACK_CHROME_UA
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @JvmStatic
    fun configurePersistentWebView(webView: WebView, context: Context, preserveAssetScheme: Boolean) {
        try {
            val cookieManager = CookieManager.getInstance()
            cookieManager.setAcceptCookie(true)
            cookieManager.setAcceptThirdPartyCookies(webView, true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                CookieManager.setAcceptFileSchemeCookies(true)
            }
        } catch (_: Throwable) {
        }

        try {
            val settings = webView.settings
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mediaPlaybackRequiresUserGesture = false
            settings.javaScriptCanOpenWindowsAutomatically = true
            settings.setSupportMultipleWindows(true)
            settings.loadsImagesAutomatically = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.setSupportZoom(true)
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

            if (!preserveAssetScheme) {
                settings.userAgentString = buildChromeUserAgent(context)
            }

            // Enable legacy AppCache only via reflection when running on older Android (< API 33)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                try {
                    val m = settings.javaClass.getMethod("setAppCacheEnabled", Boolean::class.javaPrimitiveType)
                    m.invoke(settings, true)
                } catch (_: Throwable) {
                }
            }

            // Enable Autofill / credential saving hints where supported
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
            } else {
                try {
                    val m = settings.javaClass.getMethod("setSaveFormData", Boolean::class.javaPrimitiveType)
                    m.invoke(settings, true)
                } catch (_: Throwable) {
                }
            }
        } catch (_: Throwable) {
        }
    }

    @JvmStatic
    fun attachToActivity(activity: MainActivity) {
        activeActivityRef = WeakReference(activity)
        activity.runOnUiThread {
            ensureContainerAttached(activity)
        }
    }

    private fun ensureContainerAttached(activity: MainActivity): WebView? {
        val bridgeWebView = activity.bridge?.webView ?: return null
        val parentGroup = bridgeWebView.parent as? ViewGroup ?: return null

        val wrapper = contextWrapper ?: MutableContextWrapper(activity).also { contextWrapper = it }
        wrapper.baseContext = activity

        val wv = sharedWebView ?: WebView(wrapper).also { created ->
            configurePersistentWebView(created, activity, preserveAssetScheme = false)
            created.setBackgroundColor(Color.WHITE)
            created.webViewClient = createMainWebViewClient(activity)
            created.webChromeClient = createMainWebChromeClient(activity)
            sharedWebView = created
            val savedLast = getPrefs(activity).getString(KEY_LAST_URL, "") ?: ""
            if (savedLast.startsWith("http")) {
                lastLoadedUrl = savedLast
            }
        }

        val container = containerLayout ?: FrameLayout(wrapper).also { box ->
            box.setBackgroundColor(Color.WHITE)
            box.visibility = View.GONE
            containerLayout = box
        }

        val bar = progressBar ?: ProgressBar(wrapper, null, android.R.attr.progressBarStyleHorizontal).also { pb ->
            pb.max = 100
            pb.visibility = View.GONE
            progressBar = pb
        }

        if (wv.parent !== container) {
            (wv.parent as? ViewGroup)?.removeView(wv)
            container.addView(
                wv,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }

        if (bar.parent !== container) {
            (bar.parent as? ViewGroup)?.removeView(bar)
            val dp3 = Math.max(4, Math.round(3f * activity.resources.displayMetrics.density))
            container.addView(
                bar,
                FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp3, Gravity.TOP),
            )
        }

        if (container.parent !== parentGroup) {
            (container.parent as? ViewGroup)?.removeView(container)
            val lp = FrameLayout.LayoutParams(1, 1)
            parentGroup.addView(container, lp)
        }

        return wv
    }

    @JvmStatic
    fun openUrl(activity: MainActivity, url: String) {
        val trimmed = url.trim()
        if (trimmed.isEmpty()) return
        activity.runOnUiThread {
            val wv = ensureContainerAttached(activity) ?: return@runOnUiThread
            configurePersistentWebView(wv, activity, preserveAssetScheme = false)
            if (lastLoadedUrl != trimmed || wv.url.isNullOrBlank()) {
                lastLoadedUrl = trimmed
                saveLastUrl(activity, trimmed)
                wv.loadUrl(trimmed)
            }
        }
    }

    @JvmStatic
    fun setBounds(
        activity: MainActivity,
        leftCss: Float,
        topCss: Float,
        widthCss: Float,
        heightCss: Float,
        viewportWidthCss: Float,
        viewportHeightCss: Float,
        visible: Boolean,
    ) {
        activity.runOnUiThread {
            val wv = ensureContainerAttached(activity) ?: return@runOnUiThread
            val container = containerLayout ?: return@runOnUiThread
            val bridgeWv = activity.bridge?.webView ?: return@runOnUiThread

            if (!visible || widthCss <= 2f || heightCss <= 2f || bridgeWv.width <= 0 || bridgeWv.height <= 0) {
                isVisibleFlag = false
                container.visibility = View.GONE
                return@runOnUiThread
            }

            val density = activity.resources.displayMetrics.density
            val scaleX = if (viewportWidthCss > 0f) bridgeWv.width.toFloat() / viewportWidthCss else density
            val scaleY = if (viewportHeightCss > 0f) bridgeWv.height.toFloat() / viewportHeightCss else density

            val pxLeft = bridgeWv.left + Math.round(leftCss * scaleX)
            val pxTop = bridgeWv.top + Math.round(topCss * scaleY)
            val pxWidth = Math.max(1, Math.round(widthCss * scaleX))
            val pxHeight = Math.max(1, Math.round(heightCss * scaleY))

            val lp = (container.layoutParams as? ViewGroup.MarginLayoutParams)
                ?: FrameLayout.LayoutParams(pxWidth, pxHeight)
            if (lp.width != pxWidth || lp.height != pxHeight || lp.leftMargin != pxLeft || lp.topMargin != pxTop) {
                lp.width = pxWidth
                lp.height = pxHeight
                lp.leftMargin = pxLeft
                lp.topMargin = pxTop
                container.layoutParams = lp
            }

            isVisibleFlag = true
            if (container.visibility != View.VISIBLE) {
                container.visibility = View.VISIBLE
                container.bringToFront()
            }
            if (wv.url.isNullOrBlank() && lastLoadedUrl.startsWith("http")) {
                wv.loadUrl(lastLoadedUrl)
            }
        }
    }

    @JvmStatic
    fun setVisible(activity: MainActivity, visible: Boolean) {
        activity.runOnUiThread {
            isVisibleFlag = visible
            val container = containerLayout ?: return@runOnUiThread
            container.visibility = if (visible) View.VISIBLE else View.GONE
            if (visible) {
                container.bringToFront()
            }
        }
    }

    @JvmStatic
    fun goBack(activity: MainActivity): Boolean {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            val wv = sharedWebView ?: return false
            return if (wv.canGoBack()) {
                wv.goBack()
                true
            } else {
                false
            }
        }
        val didGoBack = AtomicBoolean(false)
        val latch = CountDownLatch(1)
        activity.runOnUiThread {
            try {
                val wv = sharedWebView
                if (wv != null && wv.canGoBack()) {
                    wv.goBack()
                    didGoBack.set(true)
                }
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(1500, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
        return didGoBack.get()
    }

    @JvmStatic
    fun handleBackIfVisible(): Boolean {
        val wv = sharedWebView ?: return false
        if (!isVisibleFlag || containerLayout?.visibility != View.VISIBLE) return false
        if (wv.canGoBack()) {
            wv.goBack()
            return true
        }
        return false
    }

    @JvmStatic
    fun goForward(activity: MainActivity) {
        activity.runOnUiThread {
            val wv = sharedWebView ?: return@runOnUiThread
            if (wv.canGoForward()) {
                wv.goForward()
            }
        }
    }

    @JvmStatic
    fun reload(activity: MainActivity) {
        activity.runOnUiThread {
            val wv = sharedWebView ?: return@runOnUiThread
            wv.reload()
        }
    }

    @JvmStatic
    fun flushCookies() {
        try {
            CookieManager.getInstance().flush()
        } catch (_: Throwable) {
        }
    }

    @JvmStatic
    fun onActivityPause() {
        flushCookies()
    }

    @JvmStatic
    fun onActivityDestroy(activity: MainActivity) {
        flushCookies()
        try {
            popupDialog?.dismiss()
            popupDialog = null
        } catch (_: Throwable) {
        }
        try {
            containerLayout?.let { c ->
                (c.parent as? ViewGroup)?.removeView(c)
            }
        } catch (_: Throwable) {
        }
        if (activeActivityRef?.get() === activity) {
            activeActivityRef = null
        }
    }

    /**
     * Explicit user action ONLY ("Đăng xuất tất cả"). Never called automatically on pause/destroy.
     */
    @JvmStatic
    fun logoutAllAccounts(activity: MainActivity, onComplete: Runnable) {
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                cm.removeAllCookies {
                    try {
                        cm.removeSessionCookies(null)
                        cm.flush()
                    } catch (_: Throwable) {
                    }
                    activity.runOnUiThread {
                        try {
                            WebStorage.getInstance().deleteAllData()
                        } catch (_: Throwable) {
                        }
                        try {
                            sharedWebView?.let { wv ->
                                wv.clearHistory()
                                wv.clearFormData()
                                wv.loadUrl("https://www.google.com/")
                            }
                            lastLoadedUrl = "https://www.google.com/"
                        } catch (_: Throwable) {
                        }
                        try {
                            getPrefs(activity).edit().clear().apply()
                        } catch (_: Throwable) {
                        }
                        onComplete.run()
                    }
                }
            } catch (_: Throwable) {
                onComplete.run()
            }
        }
    }

    /**
     * Reads real CookieManager cookies across core services + visited domains. Zero mock status.
     */
    @JvmStatic
    fun getSavedAccountsSummary(context: Context): List<WebAccountStatus> {
        val cm = try {
            CookieManager.getInstance()
        } catch (_: Throwable) {
            return emptyList()
        }

        val results = mutableListOf<WebAccountStatus>()
        val coveredDomains = mutableSetOf<String>()

        for (spec in CORE_SERVICES) {
            coveredDomains.add(spec.domain)
            val cookieNames = linkedSetOf<String>()
            for (u in spec.checkUrls) {
                val raw = try {
                    cm.getCookie(u)
                } catch (_: Throwable) {
                    null
                }
                if (!raw.isNullOrBlank()) {
                    parseCookieNames(raw, cookieNames)
                }
            }
            val loggedIn = cookieNames.any { key -> spec.authCookieKeys.contains(key) }
            results.add(
                WebAccountStatus(
                    id = spec.id,
                    name = spec.name,
                    domain = spec.domain,
                    loginUrl = spec.loginUrl,
                    loggedIn = loggedIn,
                    hasAnyCookie = cookieNames.isNotEmpty(),
                    cookieCount = cookieNames.size,
                ),
            )
        }

        val extras = getVisitedOrigins(context)
        for (origin in extras) {
            val host = try {
                Uri.parse(origin).host?.lowercase()?.removePrefix("www.") ?: ""
            } catch (_: Throwable) {
                ""
            }
            if (host.isBlank() || coveredDomains.any { host == it || host.endsWith(".$it") }) {
                continue
            }
            val raw = try {
                cm.getCookie(origin)
            } catch (_: Throwable) {
                null
            }
            if (!raw.isNullOrBlank()) {
                val names = linkedSetOf<String>()
                parseCookieNames(raw, names)
                if (names.isNotEmpty()) {
                    coveredDomains.add(host)
                    results.add(
                        WebAccountStatus(
                            id = "custom_$host",
                            name = host,
                            domain = host,
                            loginUrl = origin,
                            loggedIn = true,
                            hasAnyCookie = true,
                            cookieCount = names.size,
                        ),
                    )
                }
            }
        }

        return results
    }

    private fun parseCookieNames(rawHeader: String, out: MutableSet<String>) {
        rawHeader.split(";").forEach { part ->
            val eq = part.indexOf('=')
            if (eq > 0) {
                val name = part.substring(0, eq).trim()
                val value = part.substring(eq + 1).trim()
                if (name.isNotEmpty() && value.isNotEmpty()) {
                    out.add(name)
                }
            }
        }
    }

    private fun createMainWebViewClient(activity: MainActivity): WebViewClient {
        return object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUri = request?.url ?: return false
                return handleUrlNavigation(activity, view, targetUri)
            }

            @Suppress("DEPRECATION")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                if (url.isNullOrBlank()) return false
                return handleUrlNavigation(activity, view, Uri.parse(url))
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrBlank()) {
                    lastLoadedUrl = url
                    emitNavState(view, url, loading = true)
                }
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                flushCookies()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                flushCookies()
                if (!url.isNullOrBlank() && url.startsWith("http")) {
                    lastLoadedUrl = url
                    saveLastUrl(activity, url)
                    recordOriginIfCookiesPresent(activity, url)
                    emitNavState(view, url, loading = false)
                }
            }
        }
    }

    private fun createMainWebChromeClient(activity: MainActivity): WebChromeClient {
        return object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                val bar = progressBar ?: return
                if (newProgress in 1..99) {
                    bar.visibility = View.VISIBLE
                    bar.progress = newProgress
                } else {
                    bar.visibility = View.GONE
                }
            }

            @SuppressLint("SetJavaScriptEnabled")
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val act = activeActivityRef?.get() ?: activity
                if (act.isFinishing || act.isDestroyed) return false
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false

                val popupWv = WebView(act)
                configurePersistentWebView(popupWv, act, preserveAssetScheme = false)
                popupWv.setBackgroundColor(Color.WHITE)

                val dialog = Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar)
                popupDialog?.dismiss()
                popupDialog = dialog

                val root = LinearLayout(act).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundColor(Color.parseColor("#0f172a"))
                }

                val header = LinearLayout(act).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    val pad = Math.round(10f * act.resources.displayMetrics.density)
                    setPadding(pad, pad, pad, pad)
                    setBackgroundColor(Color.parseColor("#082f49"))
                }

                val titleTv = TextView(act).apply {
                    text = "Đăng nhập bảo mật"
                    setTextColor(Color.WHITE)
                    textSize = 14f
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                }

                val closeBtn = Button(act).apply {
                    text = "Đóng"
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#be123c"))
                    setOnClickListener {
                        flushCookies()
                        dialog.dismiss()
                    }
                }

                header.addView(titleTv)
                header.addView(closeBtn)

                val popupProgress = ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal).apply {
                    max = 100
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        Math.max(4, Math.round(3f * act.resources.displayMetrics.density)),
                    )
                }

                popupWv.layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    0,
                    1f,
                )

                root.addView(header)
                root.addView(popupProgress)
                root.addView(popupWv)
                dialog.setContentView(root)

                dialog.setOnDismissListener {
                    flushCookies()
                    try {
                        popupWv.stopLoading()
                        (popupWv.parent as? ViewGroup)?.removeView(popupWv)
                        popupWv.destroy()
                    } catch (_: Throwable) {
                    }
                    if (popupDialog === dialog) {
                        popupDialog = null
                    }
                }

                popupWv.webChromeClient = object : WebChromeClient() {
                    override fun onProgressChanged(v: WebView?, p: Int) {
                        popupProgress.visibility = if (p in 1..99) View.VISIBLE else View.GONE
                        popupProgress.progress = p
                    }

                    override fun onReceivedTitle(v: WebView?, title: String?) {
                        if (!title.isNullOrBlank()) {
                            titleTv.text = title
                        }
                    }

                    override fun onCloseWindow(window: WebView?) {
                        flushCookies()
                        if (dialog.isShowing) {
                            dialog.dismiss()
                        }
                    }
                }

                popupWv.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
                        val u = req?.url ?: return false
                        return handleUrlNavigation(act, v, u)
                    }

                    override fun onPageFinished(v: WebView?, url: String?) {
                        super.onPageFinished(v, url)
                        flushCookies()
                        if (!url.isNullOrBlank() && url.startsWith("http")) {
                            recordOriginIfCookiesPresent(act, url)
                        }
                    }
                }

                transport.webView = popupWv
                resultMsg.sendToTarget()
                dialog.show()
                return true
            }
        }
    }

    private fun handleUrlNavigation(activity: Activity, view: WebView?, uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme == "http" || scheme == "https" || scheme == "about" || scheme == "blob" || scheme == "data") {
            return false // Load directly inside this persistent WebView
        }

        if (scheme == "intent") {
            val raw = uri.toString()
            val marker = "S.browser_fallback_url="
            val idx = raw.indexOf(marker)
            if (idx >= 0) {
                val tail = raw.substring(idx + marker.length)
                val end = tail.indexOf(';')
                val encodedFallback = if (end >= 0) tail.substring(0, end) else tail
                val decoded = Uri.decode(encodedFallback)
                if (decoded.startsWith("http://") || decoded.startsWith("https://")) {
                    view?.loadUrl(decoded)
                    return true
                }
            }
            return true
        }

        if (scheme == "tel" || scheme == "mailto" || scheme == "sms" || scheme == "smsto") {
            try {
                val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                activity.startActivity(intent)
            } catch (_: Throwable) {
            }
            return true
        }

        // Block unwanted app-hijack deep links (e.g. shopeevn://) so login stays inside Tab 4 Web
        return true
    }

    private fun emitNavState(view: WebView?, url: String, loading: Boolean) {
        try {
            val payload = HashMap<String, Any>()
            payload["url"] = url
            payload["title"] = view?.title ?: ""
            payload["canGoBack"] = view?.canGoBack() ?: false
            payload["canGoForward"] = view?.canGoForward() ?: false
            payload["loading"] = loading
            ViLuongBridgePlugin.dispatchIntentEvent("web_nav_state", payload)
        } catch (_: Throwable) {
        }
    }

    private fun getPrefs(context: Context): SharedPreferences {
        return context.getSharedPreferences(PREFS_WEB_SESSIONS, Context.MODE_PRIVATE)
    }

    private fun saveLastUrl(context: Context, url: String) {
        try {
            getPrefs(context).edit().putString(KEY_LAST_URL, url).apply()
        } catch (_: Throwable) {
        }
    }

    private fun recordOriginIfCookiesPresent(context: Context, url: String) {
        try {
            val uri = Uri.parse(url)
            val scheme = uri.scheme ?: return
            val host = uri.host ?: return
            val origin = "$scheme://$host"
            val cookie = CookieManager.getInstance().getCookie(origin)
            if (cookie.isNullOrBlank()) return
            val existing = getVisitedOrigins(context).toMutableSet()
            if (existing.add(origin)) {
                getPrefs(context).edit().putStringSet(KEY_VISITED_ORIGINS, existing).apply()
            }
        } catch (_: Throwable) {
        }
    }

    private fun getVisitedOrigins(context: Context): Set<String> {
        return try {
            getPrefs(context).getStringSet(KEY_VISITED_ORIGINS, emptySet()) ?: emptySet()
        } catch (_: Throwable) {
            emptySet()
        }
    }
}
