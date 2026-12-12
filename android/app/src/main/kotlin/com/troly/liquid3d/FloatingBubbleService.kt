package com.troly.liquid3d

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.*
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

class FloatingBubbleService : Service() {

    enum class BubbleVisualState {
        LISTENING,
        THINKING,
        SPEAKING,
        ERROR
    }

    companion object {
        const val CHANNEL_ID = "troly_overlay_channel"
        const val NOTIF_ID = 3002
        const val PREFS_BUBBLE = "troly_bubble_overlay_prefs"
        const val KEY_BUBBLE_X = "bubble_pos_x"
        const val KEY_BUBBLE_Y = "bubble_pos_y"

        const val ACTION_SHOW = "com.troly.liquid3d.BUBBLE_SHOW"
        const val ACTION_HIDE = "com.troly.liquid3d.BUBBLE_HIDE"
        const val ACTION_UPDATE_STATE = "com.troly.liquid3d.BUBBLE_UPDATE_STATE"
        const val ACTION_SET_LISTENING = "com.troly.liquid3d.BUBBLE_LISTENING"
        const val ACTION_SET_RMS = "com.troly.liquid3d.BUBBLE_SET_RMS"
        const val ACTION_SHOW_MUSIC_ISLAND = "com.troly.liquid3d.MUSIC_ISLAND_SHOW"
        const val ACTION_HIDE_MUSIC_ISLAND = "com.troly.liquid3d.MUSIC_ISLAND_HIDE"

        @Volatile
        var isListeningState = false
        @Volatile
        var isBubbleCurrentlyVisible = false
        @Volatile
        var activeSessionId: Long = 0L
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var windowManager: WindowManager? = null
    private var bubbleView: LiquidGlassBubbleView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var dismissTargetView: DismissTargetView? = null
    private var dismissTargetParams: WindowManager.LayoutParams? = null
    private var dismissHighlighted = false
    private var isAnimatingHide = false

    private var musicIslandView: android.widget.LinearLayout? = null
    private var musicIslandTitleView: android.widget.TextView? = null
    private var musicIslandToggleBtn: android.widget.TextView? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createOverlayChannel()
        startForegroundOverlaySafely()
        // CRITICAL: Never add any bubble view in onCreate() — bubble stays strictly hidden until explicitly triggered
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundOverlaySafely()
        val action = intent?.action

        when (action) {
            ACTION_HIDE -> {
                val reqSession = intent.getLongExtra("sessionId", 0L)
                val force = intent.getBooleanExtra("force", false)
                if (force || reqSession == 0L || reqSession == activeSessionId) {
                    activeSessionId = 0L
                    isListeningState = false
                    hideBubbleSmoothly()
                }
            }
            ACTION_SHOW -> {
                val isLockedNow = ChineseRomHelper.isDeviceLocked(this)
                if (!AssistantForegroundService.isBubbleEnabledPref(this) ||
                    !Settings.canDrawOverlays(this) ||
                    (MainActivity.isForegroundVisible && !isLockedNow)
                ) {
                    activeSessionId = 0L
                    isListeningState = false
                    removeBubbleImmediate()
                    stopIfNothingVisible()
                    return START_NOT_STICKY
                }
                val reqSession = intent.getLongExtra("sessionId", 0L)
                if (reqSession > 0L) {
                    activeSessionId = reqSession
                }
                val stateStr = intent.getStringExtra("state") ?: BubbleVisualState.LISTENING.name
                val state = parseVisualState(stateStr, intent.getBooleanExtra("listening", true))
                val statusText = intent.getStringExtra("statusText") ?: defaultLabelForState(state)
                isListeningState = state == BubbleVisualState.LISTENING
                showOrUpdateBubble(state, statusText)
            }
            ACTION_UPDATE_STATE -> {
                val reqSession = intent.getLongExtra("sessionId", 0L)
                if (reqSession > 0L && activeSessionId > 0L && reqSession != activeSessionId) {
                    return START_NOT_STICKY
                }
                if (bubbleView == null || !Settings.canDrawOverlays(this)) {
                    return START_NOT_STICKY
                }
                val stateStr = intent.getStringExtra("state") ?: BubbleVisualState.LISTENING.name
                val state = parseVisualState(stateStr, stateStr == BubbleVisualState.LISTENING.name)
                val statusText = intent.getStringExtra("statusText") ?: defaultLabelForState(state)
                isListeningState = state == BubbleVisualState.LISTENING
                bubbleView?.setVisualState(state, statusText)
            }
            ACTION_SET_LISTENING -> {
                val listening = intent.getBooleanExtra("listening", false)
                isListeningState = listening
                if (bubbleView != null) {
                    val st = if (listening) BubbleVisualState.LISTENING else BubbleVisualState.THINKING
                    bubbleView?.setVisualState(st, defaultLabelForState(st))
                }
            }
            ACTION_SET_RMS -> {
                val rms = intent.getFloatExtra("rms", 0f)
                bubbleView?.setRmsLevel(rms)
            }
            ACTION_SHOW_MUSIC_ISLAND -> {
                val title = intent.getStringExtra("title") ?: "Đang phát nhạc"
                val playing = intent.getBooleanExtra("playing", true)
                showOrUpdateMusicIsland(title, playing)
            }
            ACTION_HIDE_MUSIC_ISLAND -> {
                removeMusicIsland()
                stopIfNothingVisible()
            }
            else -> {
                // System restarted service after process kill with null intent: remain strictly hidden!
                stopIfNothingVisible()
            }
        }
        return START_NOT_STICKY
    }

    private fun parseVisualState(raw: String, fallbackListening: Boolean): BubbleVisualState {
        return try {
            BubbleVisualState.valueOf(raw.uppercase())
        } catch (_: Exception) {
            if (fallbackListening) BubbleVisualState.LISTENING else BubbleVisualState.THINKING
        }
    }

    private fun defaultLabelForState(state: BubbleVisualState): String = when (state) {
        BubbleVisualState.LISTENING -> "Đang nghe..."
        BubbleVisualState.THINKING -> "Đang nghĩ..."
        BubbleVisualState.SPEAKING -> "Đang trả lời..."
        BubbleVisualState.ERROR -> "Chưa nghe rõ"
    }

    private fun createOverlayChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "Bong bóng Trợ Lý Liquid 3D",
                    NotificationManager.IMPORTANCE_MIN
                ).apply {
                    description = "Hiển thị bong bóng trợ lý nổi khi được đánh thức"
                    setShowBadge(false)
                }
                val nm = getSystemService(NotificationManager::class.java)
                nm.createNotificationChannel(channel)
            } catch (_: Exception) {
            }
        }
    }

    private fun buildOverlayNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            3002,
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                putExtra("open_tab", 3)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Trợ Lý Liquid 3D")
            .setContentText(if (isBubbleCurrentlyVisible) "Bong bóng trợ lý đang hoạt động" else "Lớp nổi trợ lý")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(openIntent)
            .build()
    }

    private fun startForegroundOverlaySafely() {
        val notification = buildOverlayNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceCompat.startForeground(
                    this,
                    NOTIF_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                )
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForeground(NOTIF_ID, notification)
            }
        } catch (_: Exception) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForeground(NOTIF_ID, notification)
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
    }

    private fun stopIfNothingVisible() {
        if (bubbleView == null && musicIslandView == null) {
            stopForegroundCompat()
            stopSelf()
        }
    }

    private fun clampBubblePosition(rawX: Int, rawY: Int, widthPx: Int, heightPx: Int): Pair<Int, Int> {
        val dm = resources.displayMetrics
        val maxX = (dm.widthPixels - widthPx).coerceAtLeast(0)
        val maxY = (dm.heightPixels - heightPx).coerceAtLeast(0)
        return rawX.coerceIn(0, maxX) to rawY.coerceIn(0, maxY)
    }

    private fun saveBubblePosition(x: Int, y: Int) {
        try {
            getSharedPreferences(PREFS_BUBBLE, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_BUBBLE_X, x)
                .putInt(KEY_BUBBLE_Y, y)
                .apply()
        } catch (_: Exception) {
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showOrUpdateBubble(initialState: BubbleVisualState, statusText: String) {
        if (!Settings.canDrawOverlays(this)) return
        if (windowManager == null) {
            windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        }

        isAnimatingHide = false
        bubbleView?.let { existing ->
            existing.animate().cancel()
            existing.alpha = 1f
            existing.scaleX = 1f
            existing.scaleY = 1f
            existing.setVisualState(initialState, statusText)
            isBubbleCurrentlyVisible = true
            return
        }

        val dm = resources.displayMetrics
        val density = dm.density
        val widthPx = (116 * density).toInt()
        val heightPx = (122 * density).toInt()

        val prefs = getSharedPreferences(PREFS_BUBBLE, Context.MODE_PRIVATE)
        val defaultX = (dm.widthPixels - widthPx - (18 * density).toInt()).coerceAtLeast(16)
        val defaultY = (dm.heightPixels * 0.24f).toInt()
        val savedX = if (prefs.contains(KEY_BUBBLE_X)) prefs.getInt(KEY_BUBBLE_X, defaultX) else defaultX
        val savedY = if (prefs.contains(KEY_BUBBLE_Y)) prefs.getInt(KEY_BUBBLE_Y, defaultY) else defaultY
        val (clampedX, clampedY) = clampBubblePosition(savedX, savedY, widthPx, heightPx)

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        layoutParams = WindowManager.LayoutParams(
            widthPx,
            heightPx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = clampedX
            y = clampedY
        }

        bubbleView = LiquidGlassBubbleView(this).apply {
            setVisualState(initialState, statusText)
            alpha = 0f
            scaleX = 0.72f
            scaleY = 0.72f

            var initialX = 0
            var initialY = 0
            var initialTouchX = 0f
            var initialTouchY = 0f
            var moved = false

            setOnTouchListener { _, event ->
                val lp = layoutParams ?: return@setOnTouchListener false
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        initialX = lp.x
                        initialY = lp.y
                        initialTouchX = event.rawX
                        initialTouchY = event.rawY
                        moved = false
                        dismissHighlighted = false
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = (event.rawX - initialTouchX).toInt()
                        val dy = (event.rawY - initialTouchY).toInt()
                        if (!moved && (abs(dx) > (8 * density) || abs(dy) > (8 * density))) {
                            moved = true
                            showDismissTarget()
                        }
                        if (moved) {
                            val (nx, ny) = clampBubblePosition(initialX + dx, initialY + dy, widthPx, heightPx)
                            lp.x = nx
                            lp.y = ny
                            try {
                                windowManager?.updateViewLayout(this, lp)
                            } catch (_: Exception) {
                            }
                            updateDismissTargetHighlight(event.rawX, event.rawY)
                        }
                        true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        val overDismiss = moved && dismissHighlighted
                        hideDismissTarget()
                        if (overDismiss) {
                            AssistantForegroundService.cancelActiveWakeSession(this@FloatingBubbleService)
                            hideBubbleSmoothly()
                        } else if (moved) {
                            saveBubblePosition(lp.x, lp.y)
                        } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                            val launch = Intent(this@FloatingBubbleService, MainActivity::class.java).apply {
                                addFlags(
                                    Intent.FLAG_ACTIVITY_NEW_TASK or
                                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                                )
                                putExtra("open_tab", 3)
                                putExtra("hotword_triggered", true)
                                putExtra("handled_natively", true)
                            }
                            try {
                                startActivity(launch)
                            } catch (_: Exception) {
                            }
                            AssistantForegroundService.cancelActiveWakeSession(this@FloatingBubbleService)
                            hideBubbleSmoothly()
                        }
                        true
                    }
                    else -> false
                }
            }
        }

        try {
            windowManager?.addView(bubbleView, layoutParams)
            isBubbleCurrentlyVisible = true
            bubbleView?.animate()
                ?.alpha(1f)
                ?.scaleX(1f)
                ?.scaleY(1f)
                ?.setDuration(200L)
                ?.setInterpolator(DecelerateInterpolator())
                ?.start()
        } catch (_: Exception) {
            bubbleView = null
            isBubbleCurrentlyVisible = false
            stopIfNothingVisible()
        }
    }

    private fun showDismissTarget() {
        if (!Settings.canDrawOverlays(this) || dismissTargetView != null) return
        if (windowManager == null) {
            windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        }
        val density = resources.displayMetrics.density
        val sizePx = (66 * density).toInt()
        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        dismissTargetParams = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = (38 * density).toInt()
        }

        val target = DismissTargetView(this).apply {
            alpha = 0f
            scaleX = 0.75f
            scaleY = 0.75f
        }
        dismissTargetView = target
        try {
            windowManager?.addView(target, dismissTargetParams)
            target.animate()
                .alpha(1f)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(150L)
                .start()
        } catch (_: Exception) {
            dismissTargetView = null
        }
    }

    private fun updateDismissTargetHighlight(rawX: Float, rawY: Float) {
        val dm = resources.displayMetrics
        val density = dm.density
        val targetCenterX = dm.widthPixels / 2f
        val targetCenterY = dm.heightPixels - (71f * density)
        val dist = sqrt((rawX - targetCenterX) * (rawX - targetCenterX) + (rawY - targetCenterY) * (rawY - targetCenterY))
        val inside = dist <= (76f * density)
        if (inside != dismissHighlighted) {
            dismissHighlighted = inside
            dismissTargetView?.setHighlighted(inside)
        }
    }

    private fun hideDismissTarget() {
        dismissHighlighted = false
        val target = dismissTargetView ?: return
        dismissTargetView = null
        try {
            windowManager?.removeView(target)
        } catch (_: Exception) {
        }
    }

    private fun hideBubbleSmoothly() {
        mainHandler.post {
            hideDismissTarget()
            val view = bubbleView
            if (view == null) {
                isBubbleCurrentlyVisible = false
                stopIfNothingVisible()
                return@post
            }
            if (isAnimatingHide) return@post
            isAnimatingHide = true
            isBubbleCurrentlyVisible = false
            view.animate().cancel()
            view.animate()
                .alpha(0f)
                .scaleX(0.65f)
                .scaleY(0.65f)
                .setDuration(210L)
                .setInterpolator(DecelerateInterpolator())
                .withEndAction {
                    isAnimatingHide = false
                    removeBubbleImmediate()
                    stopIfNothingVisible()
                }
                .start()
        }
    }

    private fun removeBubbleImmediate() {
        hideDismissTarget()
        isAnimatingHide = false
        isBubbleCurrentlyVisible = false
        bubbleView?.let {
            it.animate().cancel()
            it.stopAnimation()
            try {
                windowManager?.removeViewImmediate(it)
            } catch (_: Exception) {
                try {
                    windowManager?.removeView(it)
                } catch (_: Exception) {
                }
            }
            bubbleView = null
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showOrUpdateMusicIsland(title: String, playing: Boolean) {
        if (!Settings.canDrawOverlays(this)) return
        if (windowManager == null) {
            windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        }

        if (musicIslandView != null) {
            musicIslandTitleView?.text = title
            musicIslandToggleBtn?.text = if (playing) "⏸" else "▶"
            return
        }

        val density = resources.displayMetrics.density
        val padH = (12 * density).toInt()
        val padV = (6 * density).toInt()

        val pillBg = android.graphics.drawable.GradientDrawable().apply {
            shape = android.graphics.drawable.GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.argb(235, 10, 15, 30))
            setStroke((1.5f * density).toInt(), Color.argb(140, 255, 255, 255))
        }

        val container = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = pillBg
            setPadding(padH, padV, padH, padV)
            setOnClickListener {
                val launch = Intent(this@FloatingBubbleService, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra("open_tab", 4)
                }
                try {
                    startActivity(launch)
                } catch (_: Exception) {
                }
            }
        }

        val titleTv = android.widget.TextView(this).apply {
            text = title
            setTextColor(Color.WHITE)
            textSize = 12f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.MARQUEE
            isSelected = true
            marqueeRepeatLimit = -1
            maxWidth = (180 * density).toInt()
            setPadding(0, 0, (8 * density).toInt(), 0)
        }

        val toggleBtn = android.widget.TextView(this).apply {
            text = if (playing) "⏸" else "▶"
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding((6 * density).toInt(), 0, (6 * density).toInt(), 0)
            setOnClickListener {
                AssistantForegroundService.eventCallback?.invoke("music_island_toggle", emptyMap())
            }
        }

        val closeBtn = android.widget.TextView(this).apply {
            text = "✕"
            setTextColor(Color.argb(200, 248, 113, 113))
            textSize = 13f
            setPadding((6 * density).toInt(), 0, 0, 0)
            setOnClickListener {
                removeMusicIsland()
                stopIfNothingVisible()
            }
        }

        container.addView(titleTv)
        container.addView(toggleBtn)
        container.addView(closeBtn)

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = (10 * density).toInt()
        }

        musicIslandTitleView = titleTv
        musicIslandToggleBtn = toggleBtn
        musicIslandView = container
        try {
            windowManager?.addView(container, lp)
        } catch (_: Exception) {
            musicIslandView = null
            stopIfNothingVisible()
        }
    }

    private fun removeMusicIsland() {
        musicIslandView?.let {
            try {
                windowManager?.removeViewImmediate(it)
            } catch (_: Exception) {
                try {
                    windowManager?.removeView(it)
                } catch (_: Exception) {
                }
            }
            musicIslandView = null
            musicIslandTitleView = null
            musicIslandToggleBtn = null
        }
    }

    override fun onDestroy() {
        isBubbleCurrentlyVisible = false
        isListeningState = false
        activeSessionId = 0L
        removeBubbleImmediate()
        removeMusicIsland()
        super.onDestroy()
    }
}

private class DismissTargetView(context: Context) : View(context) {
    private var highlighted = false
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
    }

    fun setHighlighted(value: Boolean) {
        if (highlighted != value) {
            highlighted = value
            animate()
                .scaleX(if (value) 1.18f else 1.0f)
                .scaleY(if (value) 1.18f else 1.0f)
                .setDuration(120L)
                .start()
            invalidate()
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cx = width / 2f
        val cy = height / 2f
        val r = width * 0.42f

        paint.style = Paint.Style.FILL
        paint.color = if (highlighted) Color.argb(235, 225, 29, 72) else Color.argb(190, 15, 23, 42)
        canvas.drawCircle(cx, cy, r, paint)

        strokePaint.strokeWidth = 3f
        strokePaint.color = if (highlighted) Color.argb(245, 255, 228, 230) else Color.argb(175, 255, 255, 255)
        canvas.drawCircle(cx, cy, r, strokePaint)

        strokePaint.strokeWidth = 5.5f
        strokePaint.strokeCap = Paint.Cap.ROUND
        strokePaint.color = Color.WHITE
        val d = r * 0.34f
        canvas.drawLine(cx - d, cy - d, cx + d, cy + d, strokePaint)
        canvas.drawLine(cx + d, cy - d, cx - d, cy + d, strokePaint)
    }
}

private class LiquidGlassBubbleView(context: Context) : View(context) {
    private var visualState = FloatingBubbleService.BubbleVisualState.LISTENING
    private var statusLabel = "Đang nghe..."
    private var rmsNormalized = 0f
    private var phase = 0f

    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 2000L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 11f * resources.displayMetrics.density
        textAlign = Paint.Align.CENTER
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }

    init {
        animator.start()
    }

    fun setVisualState(state: FloatingBubbleService.BubbleVisualState, label: String) {
        visualState = state
        statusLabel = label
        invalidate()
    }

    fun setRmsLevel(rmsDb: Float) {
        val norm = ((rmsDb + 2f) / 11f).coerceIn(0f, 1f)
        rmsNormalized = rmsNormalized * 0.45f + norm * 0.55f
        invalidate()
    }

    fun stopAnimation() {
        animator.cancel()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val density = resources.displayMetrics.density
        val cx = width / 2f
        val cy = width * 0.41f
        val baseRadius = width * 0.255f
        val pulse = when (visualState) {
            FloatingBubbleService.BubbleVisualState.LISTENING ->
                1f + rmsNormalized * 0.14f + sin(phase * PI * 2.0).toFloat() * 0.03f
            FloatingBubbleService.BubbleVisualState.SPEAKING ->
                1f + sin(phase * PI * 4.0).toFloat() * 0.055f
            FloatingBubbleService.BubbleVisualState.THINKING ->
                1f + sin(phase * PI * 2.0).toFloat() * 0.025f
            FloatingBubbleService.BubbleVisualState.ERROR -> 1f
        }
        val coreRadius = baseRadius * pulse

        // Outer glass halo rings
        when (visualState) {
            FloatingBubbleService.BubbleVisualState.LISTENING -> {
                val haloColors = intArrayOf(
                    Color.parseColor("#38BDF8"),
                    Color.parseColor("#2DD4BF"),
                    Color.parseColor("#818CF8")
                )
                for (i in haloColors.indices) {
                    val p = (phase + i * 0.33f) % 1f
                    val r = coreRadius * (1.05f + p * (0.58f + rmsNormalized * 0.35f))
                    paint.style = Paint.Style.STROKE
                    paint.strokeWidth = ((1f - p) * 4.2f + 1.4f) * density
                    paint.color = haloColors[i]
                    paint.alpha = ((1f - p) * (175 + rmsNormalized * 75)).toInt().coerceIn(0, 255)
                    canvas.drawCircle(cx, cy, r, paint)
                }
            }
            FloatingBubbleService.BubbleVisualState.THINKING -> {
                val arcR = coreRadius * 1.24f
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 3.2f * density
                paint.strokeCap = Paint.Cap.ROUND
                paint.color = Color.parseColor("#A78BFA")
                paint.alpha = 235
                val startDeg = phase * 360f
                canvas.drawArc(
                    cx - arcR,
                    cy - arcR,
                    cx + arcR,
                    cy + arcR,
                    startDeg,
                    120f,
                    false,
                    paint
                )
                paint.color = Color.parseColor("#38BDF8")
                canvas.drawArc(
                    cx - arcR,
                    cy - arcR,
                    cx + arcR,
                    cy + arcR,
                    startDeg + 180f,
                    90f,
                    false,
                    paint
                )
            }
            FloatingBubbleService.BubbleVisualState.SPEAKING -> {
                for (i in 0..1) {
                    val p = (phase * 1.3f + i * 0.5f) % 1f
                    val r = coreRadius * (1.04f + p * 0.52f)
                    paint.style = Paint.Style.STROKE
                    paint.strokeWidth = 2.6f * density
                    paint.color = Color.parseColor("#2DD4BF")
                    paint.alpha = ((1f - p) * 210).toInt().coerceIn(0, 255)
                    canvas.drawCircle(cx, cy, r, paint)
                }
            }
            FloatingBubbleService.BubbleVisualState.ERROR -> {
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 3f * density
                paint.color = Color.parseColor("#FB7185")
                paint.alpha = 220
                canvas.drawCircle(cx, cy, coreRadius * 1.18f, paint)
            }
        }

        // Core 3D Liquid Glass sphere
        val gradientColors = when (visualState) {
            FloatingBubbleService.BubbleVisualState.LISTENING -> intArrayOf(
                Color.argb(242, 224, 247, 255),
                Color.argb(228, 56, 189, 248),
                Color.argb(242, 14, 116, 144)
            )
            FloatingBubbleService.BubbleVisualState.THINKING -> intArrayOf(
                Color.argb(242, 237, 233, 254),
                Color.argb(228, 139, 92, 246),
                Color.argb(242, 67, 56, 202)
            )
            FloatingBubbleService.BubbleVisualState.SPEAKING -> intArrayOf(
                Color.argb(242, 204, 251, 241),
                Color.argb(228, 45, 212, 191),
                Color.argb(242, 15, 118, 110)
            )
            FloatingBubbleService.BubbleVisualState.ERROR -> intArrayOf(
                Color.argb(242, 254, 226, 226),
                Color.argb(228, 251, 113, 133),
                Color.argb(242, 159, 18, 57)
            )
        }

        paint.style = Paint.Style.FILL
        paint.alpha = 255
        paint.shader = RadialGradient(
            cx - coreRadius * 0.34f,
            cy - coreRadius * 0.34f,
            coreRadius * 1.45f,
            gradientColors,
            floatArrayOf(0f, 0.55f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawCircle(cx, cy, coreRadius, paint)
        paint.shader = null

        // Top specular glass highlight
        paint.color = Color.argb(145, 255, 255, 255)
        canvas.drawOval(
            cx - coreRadius * 0.56f,
            cy - coreRadius * 0.78f,
            cx + coreRadius * 0.34f,
            cy - coreRadius * 0.25f,
            paint
        )

        // Inner glass rim
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2f * density
        paint.color = Color.argb(215, 255, 255, 255)
        canvas.drawCircle(cx, cy, coreRadius, paint)

        // Center vector indicator
        when (visualState) {
            FloatingBubbleService.BubbleVisualState.LISTENING -> drawMicIcon(canvas, cx, cy, coreRadius, density)
            FloatingBubbleService.BubbleVisualState.SPEAKING -> drawEqualizerBars(canvas, cx, cy, coreRadius, density)
            FloatingBubbleService.BubbleVisualState.THINKING -> drawOrbitDots(canvas, cx, cy, coreRadius, density)
            FloatingBubbleService.BubbleVisualState.ERROR -> drawMicIcon(canvas, cx, cy, coreRadius, density)
        }

        // Compact bottom glass status badge
        if (statusLabel.isNotBlank()) {
            val pillTop = cy + coreRadius + 6f * density
            val pillHeight = 20f * density
            val textW = labelPaint.measureText(statusLabel)
            val halfPillW = (textW / 2f + 10f * density).coerceAtLeast(36f * density)
            val rect = RectF(cx - halfPillW, pillTop, cx + halfPillW, pillTop + pillHeight)

            paint.style = Paint.Style.FILL
            paint.color = Color.argb(215, 10, 18, 36)
            canvas.drawRoundRect(rect, 999f, 999f, paint)

            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1f * density
            paint.color = Color.argb(155, 255, 255, 255)
            canvas.drawRoundRect(rect, 999f, 999f, paint)

            val textBaseline = pillTop + pillHeight * 0.69f
            canvas.drawText(statusLabel, cx, textBaseline, labelPaint)
        }
    }

    private fun drawMicIcon(canvas: Canvas, cx: Float, cy: Float, coreRadius: Float, density: Float) {
        paint.style = Paint.Style.FILL
        paint.color = Color.WHITE
        val micW = coreRadius * 0.23f
        val micH = coreRadius * 0.40f
        canvas.drawRoundRect(cx - micW, cy - micH, cx + micW, cy + micH * 0.28f, micW, micW, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2.2f * density
        paint.strokeCap = Paint.Cap.ROUND
        canvas.drawArc(
            cx - micW * 1.5f,
            cy - micH * 0.25f,
            cx + micW * 1.5f,
            cy + micH * 0.72f,
            0f,
            180f,
            false,
            paint
        )
        canvas.drawLine(cx, cy + micH * 0.72f, cx, cy + micH * 1.12f, paint)
    }

    private fun drawEqualizerBars(canvas: Canvas, cx: Float, cy: Float, coreRadius: Float, density: Float) {
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 3f * density
        paint.strokeCap = Paint.Cap.ROUND
        paint.color = Color.WHITE
        val offsets = floatArrayOf(-0.34f, -0.11f, 0.11f, 0.34f)
        for (idx in offsets.indices) {
            val h = coreRadius * (0.24f + 0.26f * abs(sin((phase * PI * 4.0) + idx * 1.1)).toFloat())
            val x = cx + coreRadius * offsets[idx]
            canvas.drawLine(x, cy - h, x, cy + h, paint)
        }
    }

    private fun drawOrbitDots(canvas: Canvas, cx: Float, cy: Float, coreRadius: Float, density: Float) {
        paint.style = Paint.Style.FILL
        paint.color = Color.WHITE
        val r = 2.8f * density
        val spacing = coreRadius * 0.30f
        for (i in -1..1) {
            val bounce = sin((phase * PI * 2.0) + i * 0.9).toFloat() * (3f * density)
            canvas.drawCircle(cx + i * spacing, cy + bounce, r, paint)
        }
    }
}
