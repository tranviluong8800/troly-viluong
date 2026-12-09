package com.troly.liquid3d

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.*
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

class FloatingBubbleService : Service() {

    companion object {
        const val ACTION_SHOW = "com.troly.liquid3d.BUBBLE_SHOW"
        const val ACTION_HIDE = "com.troly.liquid3d.BUBBLE_HIDE"
        const val ACTION_SET_LISTENING = "com.troly.liquid3d.BUBBLE_LISTENING"
        const val ACTION_SHOW_MUSIC_ISLAND = "com.troly.liquid3d.MUSIC_ISLAND_SHOW"
        const val ACTION_HIDE_MUSIC_ISLAND = "com.troly.liquid3d.MUSIC_ISLAND_HIDE"
        var isListeningState = false
    }

    private var windowManager: WindowManager? = null
    private var bubbleView: LiquidGlassBubbleView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var musicIslandView: android.widget.LinearLayout? = null
    private var musicIslandTitleView: android.widget.TextView? = null
    private var musicIslandToggleBtn: android.widget.TextView? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HIDE -> {
                removeBubble()
                removeMusicIsland()
                stopSelf()
            }
            ACTION_SET_LISTENING -> {
                isListeningState = intent.getBooleanExtra("listening", false)
                bubbleView?.setListening(isListeningState)
            }
            ACTION_SHOW_MUSIC_ISLAND -> {
                val title = intent.getStringExtra("title") ?: "Đang phát nhạc"
                val playing = intent.getBooleanExtra("playing", true)
                showOrUpdateMusicIsland(title, playing)
            }
            ACTION_HIDE_MUSIC_ISLAND -> {
                removeMusicIsland()
            }
            else -> {
                isListeningState = intent?.getBooleanExtra("listening", isListeningState) ?: isListeningState
                showBubble()
                bubbleView?.setListening(isListeningState)
            }
        }
        return START_STICKY
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showBubble() {
        if (!Settings.canDrawOverlays(this)) return
        if (bubbleView != null) return

        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val density = resources.displayMetrics.density
        val sizePx = (96 * density).toInt()

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        layoutParams = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (24 * density).toInt()
            y = (220 * density).toInt()
        }

        bubbleView = LiquidGlassBubbleView(this).apply {
            setListening(isListeningState)
            var initialX = 0
            var initialY = 0
            var initialTouchX = 0f
            var initialTouchY = 0f
            var moved = false

            setOnTouchListener { _, event ->
                val lp = layoutParams ?: return@setOnTouchListener false
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        initialX = lp.x
                        initialY = lp.y
                        initialTouchX = event.rawX
                        initialTouchY = event.rawY
                        moved = false
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = (event.rawX - initialTouchX).toInt()
                        val dy = (event.rawY - initialTouchY).toInt()
                        if (kotlin.math.abs(dx) > 10 || kotlin.math.abs(dy) > 10) moved = true
                        lp.x = initialX + dx
                        lp.y = initialY + dy
                        windowManager?.updateViewLayout(this, lp)
                        true
                    }
                    MotionEvent.ACTION_UP -> {
                        if (!moved) {
                            val launch = Intent(this@FloatingBubbleService, MainActivity::class.java).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                                putExtra("open_tab", 2)
                                putExtra("start_listening", true)
                            }
                            startActivity(launch)
                        }
                        true
                    }
                    else -> false
                }
            }
        }

        windowManager?.addView(bubbleView, layoutParams)
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showOrUpdateMusicIsland(title: String, playing: Boolean) {
        if (!Settings.canDrawOverlays(this)) return
        if (windowManager == null) {
            windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        }

        if (musicIslandView != null) {
            musicIslandTitleView?.text = "🎵 $title"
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
                startActivity(launch)
            }
        }

        val titleTv = android.widget.TextView(this).apply {
            text = "🎵 $title"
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
            setOnClickListener { removeMusicIsland() }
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
        windowManager?.addView(container, lp)
    }

    private fun removeMusicIsland() {
        musicIslandView?.let {
            try {
                windowManager?.removeView(it)
            } catch (_: Exception) {
            }
            musicIslandView = null
            musicIslandTitleView = null
            musicIslandToggleBtn = null
        }
    }

    private fun removeBubble() {
        bubbleView?.let {
            it.stopAnimation()
            windowManager?.removeView(it)
            bubbleView = null
        }
    }

    override fun onDestroy() {
        removeBubble()
        removeMusicIsland()
        super.onDestroy()
    }
}

private class LiquidGlassBubbleView(context: Context) : View(context) {
    private var listening = false
    private var phase = 0f
    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 2400L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }

    private val ringColors = intArrayOf(
        Color.parseColor("#38BDF8"),
        Color.parseColor("#818CF8"),
        Color.parseColor("#F472B6"),
        Color.parseColor("#34D399"),
        Color.parseColor("#FBBF24")
    )

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val notePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = 26f
        textAlign = Paint.Align.CENTER
        typeface = Typeface.DEFAULT_BOLD
    }

    init {
        animator.start()
    }

    fun setListening(value: Boolean) {
        listening = value
        invalidate()
    }

    fun stopAnimation() {
        animator.cancel()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cx = width / 2f
        val cy = height / 2f
        val coreRadius = width * 0.25f

        // Expanding multi-color aura rings from small to large when listening
        if (listening) {
            for (i in ringColors.indices) {
                val p = (phase + i * 0.2f) % 1f
                val r = coreRadius * (1.0f + p * 0.95f)
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = (1f - p) * 6f + 1.5f
                paint.color = ringColors[i]
                paint.alpha = ((1f - p) * 210).toInt().coerceIn(0, 255)
                canvas.drawCircle(cx, cy, r, paint)
            }
        }

        // 3D Liquid Glass outer sphere
        paint.style = Paint.Style.FILL
        paint.alpha = 255
        paint.shader = RadialGradient(
            cx - coreRadius * 0.35f,
            cy - coreRadius * 0.35f,
            coreRadius * 1.4f,
            intArrayOf(
                Color.argb(235, 224, 247, 255),
                Color.argb(210, 56, 189, 248),
                Color.argb(230, 14, 116, 144)
            ),
            floatArrayOf(0f, 0.55f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawCircle(cx, cy, coreRadius, paint)
        paint.shader = null

        // Glass specular highlight
        paint.color = Color.argb(150, 255, 255, 255)
        canvas.drawOval(
            cx - coreRadius * 0.6f,
            cy - coreRadius * 0.78f,
            cx + coreRadius * 0.35f,
            cy - coreRadius * 0.25f,
            paint
        )

        // Rim border
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2.5f
        paint.color = Color.argb(190, 255, 255, 255)
        canvas.drawCircle(cx, cy, coreRadius, paint)

        // Microphone glyph inside sphere
        paint.style = Paint.Style.FILL
        paint.color = Color.WHITE
        val micW = coreRadius * 0.26f
        val micH = coreRadius * 0.44f
        canvas.drawRoundRect(cx - micW, cy - micH, cx + micW, cy + micH * 0.3f, micW, micW, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 4f
        canvas.drawArc(
            cx - micW * 1.5f,
            cy - micH * 0.3f,
            cx + micW * 1.5f,
            cy + micH * 0.75f,
            0f,
            180f,
            false,
            paint
        )
        canvas.drawLine(cx, cy + micH * 0.75f, cx, cy + micH * 1.15f, paint)

        // Musical notes orbiting from left to right around microphone when listening
        if (listening) {
            val notes = arrayOf("♪", "♫", "♬")
            for (i in notes.indices) {
                val t = (phase + i * 0.33f) % 1f // 0 -> 1 moves left -> right
                val x = (cx - coreRadius * 1.55f) + t * (coreRadius * 3.1f)
                val y = cy + sin(t * PI * 2.0 + i).toFloat() * (coreRadius * 0.75f)
                val scaleAlpha = (sin(t * PI) * 255).toInt().coerceIn(0, 255)
                notePaint.color = ringColors[(i + 1) % ringColors.size]
                notePaint.alpha = scaleAlpha
                canvas.drawText(notes[i], x, y, notePaint)
            }
        }
    }
}
