package com.liquice.pool

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Path
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.graphics.drawable.GradientDrawable
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.liquice.pool.vision.Point
import com.liquice.pool.vision.PixelFrame
import com.liquice.pool.vision.Rgb
import com.liquice.pool.vision.VisionConfiguration
import com.liquice.pool.vision.VisionPipeline
import com.liquice.pool.vision.VisionPipelineResult
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

class CaptureOverlayService : Service() {
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private var visionExecutor: java.util.concurrent.ExecutorService? = null
    private var visionPipeline: VisionPipeline? = null
    private val processingFrame = AtomicBoolean(false)
    @Volatile
    private var acceptingFrames = false
    @Volatile
    private var missingConfigurationLogged = false
    private var windowManager: WindowManager? = null
    private var guideView: GuideOverlayView? = null
    private var controlsView: View? = null
    private var controlsParams: WindowManager.LayoutParams? = null
    private var guidesVisible = true
    private var expanded = false
    private var frameId = 0L
    private var lastFrameNs = 0L
    private var startRequestId: String? = null
    private val receivedFrameCount = AtomicLong()
    private val droppedFrameCount = AtomicLong()
    private val processedFrameCount = AtomicLong()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        LiquiceLog.info("CaptureOverlayService onStartCommand action=${intent?.action} startId=$startId")
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action != ACTION_START) return START_NOT_STICKY
        if (projection != null) {
            LiquiceLog.warn("Ignoring duplicate capture start; the current MediaProjection remains active")
            return START_NOT_STICKY
        }

        startRequestId = intent.getStringExtra(EXTRA_START_REQUEST_ID)
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, android.app.Activity.RESULT_CANCELED)
        val resultData = getProjectionData(intent)
        if (resultCode != android.app.Activity.RESULT_OK || resultData == null) {
            LiquiceLog.error("Capture service received an invalid MediaProjection result")
            LiquiceOverlayPlugin.reportCaptureStart(startRequestId, false)
            stopSelf()
            return START_NOT_STICKY
        }

        try {
            startForegroundCompat()
            startProjection(resultCode, resultData)
            attachOverlay()
            markActive(true)
            LiquiceLog.info(
                "Capture service started; native vision configured=${visionConfiguration != null}"
            )
            LiquiceOverlayPlugin.reportCaptureStart(startRequestId, true)
            startRequestId = null
        } catch (error: Exception) {
            markActive(false)
            LiquiceLog.error("Unable to initialize the capture overlay", error)
            LiquiceOverlayPlugin.reportCaptureStart(startRequestId, false)
            startRequestId = null
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun getProjectionData(intent: Intent): Intent? {
        return if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        }
    }

    private fun startForegroundCompat() {
        LiquiceLog.info("Starting foreground service notification")
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "LIQUICE screen capture", NotificationManager.IMPORTANCE_LOW),
            )
        }
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, CaptureOverlayService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val exportIntent = PendingIntent.getActivity(
            this,
            2,
            Intent(this, LogExportActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("LIQUICE POOL is capturing")
            .setContentText("Screen capture is active. Tap Stop to end this session.")
            .setOngoing(true)
            .addAction(android.R.drawable.ic_media_pause, "Stop", stopIntent)
            .addAction(android.R.drawable.ic_menu_save, "Export logs", exportIntent)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        LiquiceLog.info("Foreground service notification is active")
    }

    private fun startProjection(resultCode: Int, data: Intent) {
        LiquiceLog.info("Creating MediaProjection with resultCode=$resultCode")
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val screenProjection = manager.getMediaProjection(resultCode, data)
            ?: throw IllegalStateException("Android did not create a MediaProjection.")
        projection = screenProjection
        screenProjection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                LiquiceLog.warn("MediaProjection stop callback received")
                stopSelf()
            }
        }, Handler(mainLooper))
        LiquiceLog.info("MediaProjection created and stop callback registered")

        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        (getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)
        val scale = min(1f, CAPTURE_MAX_DIMENSION.toFloat() / max(metrics.widthPixels, metrics.heightPixels))
        val width = max(2, (metrics.widthPixels * scale).toInt())
        val height = max(2, (metrics.heightPixels * scale).toInt())

        val thread = HandlerThread("LiquiceScreenCapture")
        thread.start()
        captureThread = thread
        captureHandler = Handler(thread.looper)
        visionExecutor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "LiquiceNativeVision").apply { isDaemon = true }
        }
        acceptingFrames = true
        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader = reader
        reader.setOnImageAvailableListener({ source -> onFrame(source) }, captureHandler)
        LiquiceLog.info("ImageReader created at ${width}x$height with maxImages=2")
        virtualDisplay = screenProjection.createVirtualDisplay(
            "LiquicePoolCapture",
            width,
            height,
            metrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            captureHandler,
        ) ?: throw IllegalStateException("Android did not create the capture VirtualDisplay.")
        LiquiceLog.info("VirtualDisplay created at ${width}x$height; hostVisible=$hostVisible")
        if (hostVisible) {
            virtualDisplay?.setSurface(null)
            LiquiceLog.info("VirtualDisplay surface paused while LIQUICE is foregrounded")
        }
    }

    private fun onFrame(reader: ImageReader) {
        if (!acceptingFrames) return
        val receivedCount = receivedFrameCount.incrementAndGet()
        val now = SystemClock.elapsedRealtimeNanos()
        val image = try {
            reader.acquireLatestImage()
        } catch (error: IllegalStateException) {
            LiquiceLog.error("ImageReader could not acquire the latest capture frame", error)
            null
        } ?: run {
            droppedFrameCount.incrementAndGet()
            logCaptureFrameStats(receivedCount)
            return
        }
        if (hostVisible) {
            droppedFrameCount.incrementAndGet()
            closeImage(image)
            logCaptureFrameStats(receivedCount)
            return
        }
        if (now - lastFrameNs < FRAME_INTERVAL_NS || !processingFrame.compareAndSet(false, true)) {
            droppedFrameCount.incrementAndGet()
            closeImage(image)
            logCaptureFrameStats(receivedCount)
            return
        }
        lastFrameNs = now
        val currentFrameId = ++frameId
        val captureTimestampMs = now / 1_000_000L
        val processStartedNs = SystemClock.elapsedRealtimeNanos()
        logCaptureFrameStats(receivedCount)
        var bitmap: Bitmap? = null
        var processingSubmitted = false
        try {
            bitmap = image.toBitmap()
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            val pixelFrame = PixelFrame(bitmap.width, bitmap.height, pixels)
            val configuration = visionConfiguration
            val executor = visionExecutor
            if (configuration != null && executor != null) {
                executor.execute {
                    try {
                        val pipeline = visionPipeline ?: VisionPipeline(configuration).also {
                            visionPipeline = it
                        }
                        visionConfiguration?.let(pipeline::configure)
                        val result = pipeline.process(currentFrameId, captureTimestampMs, pixelFrame)
                        if (result != null && acceptingFrames) {
                            publishNativePrediction(result, pixelFrame.width, pixelFrame.height)
                            LiquiceOverlayPlugin.publishNativeVision(
                                currentFrameId,
                                captureTimestampMs,
                                result.vision.processMs,
                                result.vision.balls.size,
                                result.prediction.status.name.lowercase(java.util.Locale.ROOT),
                                result.prediction.reason.name.lowercase(java.util.Locale.ROOT).replace('_', '-'),
                            )
                        }
                    } catch (error: Exception) {
                        LiquiceLog.error("Native vision engine failed for frameId=$currentFrameId", error)
                    } catch (error: OutOfMemoryError) {
                        LiquiceLog.error("Memory-related failure in native vision for frameId=$currentFrameId", error)
                    } finally {
                        val processedCount = processedFrameCount.incrementAndGet()
                        if (processedCount % FRAME_DIAGNOSTIC_INTERVAL == 0L) {
                            val processMs =
                                (SystemClock.elapsedRealtimeNanos() - processStartedNs) / 1_000_000.0
                            LiquiceLog.info(
                                "Native capture diagnostics; processedFrames=$processedCount " +
                                    "droppedFrames=${droppedFrameCount.get()} latestFrameId=$currentFrameId " +
                                    "processMs=${"%.2f".format(java.util.Locale.US, processMs)}"
                            )
                        }
                        processingFrame.set(false)
                    }
                }
                processingSubmitted = true
                missingConfigurationLogged = false
            } else if (configuration == null && !missingConfigurationLogged) {
                LiquiceLog.warn("Native vision is waiting for a valid table calibration")
                missingConfigurationLogged = true
            }

        } catch (error: OutOfMemoryError) {
            LiquiceLog.error("Memory-related failure while converting capture frameId=$currentFrameId", error)
        } catch (error: Exception) {
            LiquiceLog.error("Could not convert a captured frame", error)
        } finally {
            bitmap?.recycle()
            try {
                closeImage(image)
            } finally {
                if (!processingSubmitted) processingFrame.set(false)
            }
        }
    }

    private fun closeImage(image: Image) {
        try {
            image.close()
        } catch (error: Exception) {
            LiquiceLog.error("ImageReader frame could not be released", error)
        }
    }

    private fun logCaptureFrameStats(receivedCount: Long) {
        if (receivedCount % FRAME_DIAGNOSTIC_INTERVAL == 0L) {
            LiquiceLog.info(
                "Capture frame diagnostics; receivedFrames=$receivedCount " +
                    "droppedFrames=${droppedFrameCount.get()}"
            )
        }
    }

    private fun publishNativePrediction(result: VisionPipelineResult, width: Int, height: Int) {
        val geometry = result.screenGeometry
        val json = if (geometry == null) {
            null
        } else {
            fun points(values: List<Point>?) = values?.let { points ->
                JSONArray().also { array ->
                    points.forEach { point ->
                        array.put(JSONObject().put("x", point.x / width).put("y", point.y / height))
                    }
                }
            }
            JSONObject()
                .put("cuePath", points(geometry.cuePath))
                .put("objectPath", points(geometry.objectPath))
                .put(
                    "contact",
                    geometry.contact?.let { JSONObject().put("x", it.x / width).put("y", it.y / height) },
                )
                .put("held", result.prediction.status.name == "HELD")
                .toString()
        }
        guideView?.post { guideView?.setGeometry(json) }
    }

    private fun Image.toBitmap(): Bitmap {
        val plane = planes.firstOrNull() ?: throw IllegalStateException("Captured frame has no pixels.")
        val pixelStride = plane.pixelStride
        val paddedWidth = width + (plane.rowStride - pixelStride * width) / pixelStride
        val padded = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
        var keepPadded = false
        try {
            val buffer = plane.buffer
            buffer.rewind()
            padded.copyPixelsFromBuffer(buffer)
            if (paddedWidth == width) {
                keepPadded = true
                return padded
            }
            return Bitmap.createBitmap(padded, 0, 0, width, height)
        } finally {
            if (!keepPadded) padded.recycle()
        }
    }

    private fun attachOverlay() {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
            !android.provider.Settings.canDrawOverlays(this)
        ) {
            throw IllegalStateException("Display-over-other-apps permission is no longer available.")
        }
        val manager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = manager

        val guide = GuideOverlayView(this)
        guideView = guide
        val guideParams = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                overlayWindowType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                alpha = GUIDE_WINDOW_ALPHA
            }
        manager.addView(guide, guideParams)
        LiquiceLog.info(
            "Guide window attached; touchable=false focusable=false alpha=${guideParams.alpha} " +
                "flags=${guideParams.flags}"
        )
        showControls()
    }

    private fun showControls() {
        val manager = windowManager ?: return
        controlsView?.let { manager.removeView(it) }
        val density = resources.displayMetrics.density
        val panel = if (expanded) createExpandedControls(density) else createBubble(density)
        controlsView = panel
        val params = controlsParams ?: WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (16 * density).toInt()
            y = (88 * density).toInt()
        }
        controlsParams = params
        manager.addView(panel, params)
        LiquiceLog.info(
            "Floating controls attached; touchable=true focusable=false expanded=$expanded " +
                "flags=${params.flags}"
        )
    }

    private fun createBubble(density: Float): View =
        TextView(this).apply {
            text = "L"
            contentDescription = "Show LIQUICE overlay controls"
            textSize = 22f
            setTextColor(Color.rgb(20, 18, 14))
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            background = roundedBackground(Color.rgb(212, 166, 86), 30f * density)
            layoutParams = LinearLayout.LayoutParams((54 * density).toInt(), (54 * density).toInt())
            setOnClickListener {
                expanded = true
                showControls()
            }
            installDrag(this)
        }

    private fun createExpandedControls(density: Float): View {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((8 * density).toInt(), (4 * density).toInt(), (8 * density).toInt(), (4 * density).toInt())
            background = roundedBackground(Color.argb(238, 29, 27, 24), 18f * density)
        }
        val brand = TextView(this).apply {
            text = "LIQUICE"
            contentDescription = "Drag LIQUICE overlay"
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            setPadding((8 * density).toInt(), 0, (8 * density).toInt(), 0)
            installDrag(this)
        }
        container.addView(brand)
        container.addView(controlButton(if (guidesVisible) "Hide lines" else "Show lines", density) {
            guidesVisible = !guidesVisible
            guideView?.visibility = if (guidesVisible) View.VISIBLE else View.INVISIBLE
            LiquiceLog.info("Prediction guide visibility changed; visible=$guidesVisible")
            expanded = true
            showControls()
        })
        container.addView(controlButton("Minimize", density) {
            expanded = false
            showControls()
        })
        container.addView(controlButton("Stop", density) { stopSelf() })
        return container
    }

    private fun controlButton(label: String, density: Float, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 11f
            minHeight = (42 * density).toInt()
            minimumHeight = (42 * density).toInt()
            minWidth = 0
            minimumWidth = 0
            setPadding((8 * density).toInt(), 0, (8 * density).toInt(), 0)
            setOnClickListener { onClick() }
        }

    private fun installDrag(view: View) {
        view.setOnTouchListener(object : View.OnTouchListener {
            private var startX = 0f
            private var startY = 0f
            private var originX = 0
            private var originY = 0
            private var moved = false

            override fun onTouch(v: View, event: MotionEvent): Boolean {
                val params = controlsParams ?: return false
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        startX = event.rawX
                        startY = event.rawY
                        originX = params.x
                        originY = params.y
                        moved = false
                        return true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = (event.rawX - startX).toInt()
                        val dy = (event.rawY - startY).toInt()
                        if (max(kotlin.math.abs(dx), kotlin.math.abs(dy)) > 4) moved = true
                        params.x = originX + dx
                        params.y = originY + dy
                        try {
                            windowManager?.updateViewLayout(controlsView, params)
                        } catch (error: IllegalArgumentException) {
                            LiquiceLog.warn("Overlay controls were removed during a drag", error)
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        if (!moved && !expanded) v.performClick()
                        return true
                    }
                }
                return false
            }
        })
    }

    private fun roundedBackground(color: Int, radius: Float) =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = radius
        }

    private fun overlayWindowType() =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

    override fun onDestroy() {
        LiquiceLog.info("CaptureOverlayService onDestroy")
        acceptingFrames = false
        markActive(false)
        removeOverlayView(controlsView, "Floating controls")
        removeOverlayView(guideView, "Guide window")
        controlsView = null
        guideView = null
        virtualDisplay?.release()
        if (virtualDisplay != null) LiquiceLog.info("VirtualDisplay released")
        virtualDisplay = null
        val reader = imageReader
        reader?.setOnImageAvailableListener(null, null)
        imageReader = null
        val thread = captureThread
        val handler = captureHandler
        if (reader != null) {
            val closeReader = Runnable {
                try {
                    reader.close()
                    LiquiceLog.info("ImageReader closed")
                } catch (error: Exception) {
                    LiquiceLog.error("ImageReader could not be closed cleanly", error)
                } finally {
                    thread?.quitSafely()
                }
            }
            if (handler == null || !handler.post(closeReader)) {
                closeReader.run()
            }
        } else {
            thread?.quitSafely()
        }
        captureThread = null
        captureHandler = null
        visionExecutor?.shutdownNow()
        visionExecutor = null
        visionPipeline = null
        projection?.let {
            LiquiceLog.info("Stopping MediaProjection during service shutdown")
            it.stop()
        }
        projection = null
        detach(this)
        serviceDestroyCount++
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        LiquiceLog.info("Capture service stopped; capture resource cleanup dispatched")
        LiquiceLog.info("CaptureOverlayService onDestroy complete")
        super.onDestroy()
    }

    private fun removeOverlayView(view: View?, label: String) {
        if (view == null) return
        try {
            windowManager?.removeView(view)
            LiquiceLog.info("$label removed")
        } catch (error: IllegalArgumentException) {
            LiquiceLog.warn("$label was already detached", error)
        } catch (error: Exception) {
            LiquiceLog.error("Could not remove $label", error)
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        LiquiceLog.info("CaptureOverlayService onTaskRemoved; retaining foreground capture session")
        super.onTaskRemoved(rootIntent)
    }

    override fun onLowMemory() {
        LiquiceLog.warn("Capture service received onLowMemory; retaining active projection")
        super.onLowMemory()
    }

    class GuideOverlayView(context: Context) : View(context) {
        private val cuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(244, 239, 230)
            strokeWidth = 5f
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            setShadowLayer(7f, 0f, 1f, Color.BLACK)
        }
        private val objectPaint = Paint(cuePaint).apply { color = Color.rgb(212, 166, 86) }
        private var cuePoints = emptyList<Pair<Float, Float>>()
        private var objectPoints = emptyList<Pair<Float, Float>>()
        private var contact: Pair<Float, Float>? = null
        private var held = false

        fun setGeometry(json: String?) {
            if (json == null) {
                cuePoints = emptyList()
                objectPoints = emptyList()
                contact = null
                invalidate()
                return
            }
            try {
                val value = JSONObject(json)
                cuePoints = readPoints(value.optJSONArray("cuePath"))
                objectPoints = readPoints(value.optJSONArray("objectPath"))
                contact = readPoint(value.optJSONObject("contact"))
                held = value.optBoolean("held", false)
                invalidate()
            } catch (error: org.json.JSONException) {
                LiquiceLog.warn("Ignored invalid native guide geometry", error)
            }
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            cuePaint.alpha = if (held) 145 else 240
            drawPath(canvas, cuePoints, cuePaint)
            drawPath(canvas, objectPoints, objectPaint)
            contact?.let { point ->
                canvas.drawCircle(point.first * width, point.second * height, 12f, objectPaint)
            }
        }

        private fun drawPath(canvas: Canvas, points: List<Pair<Float, Float>>, paint: Paint) {
            if (points.size < 2) return
            val path = Path().apply {
                moveTo(points.first().first * width, points.first().second * height)
                points.drop(1).forEach { lineTo(it.first * width, it.second * height) }
            }
            canvas.drawPath(path, paint)
        }

        private fun readPoints(array: JSONArray?): List<Pair<Float, Float>> {
            if (array == null) return emptyList()
            return buildList {
                for (i in 0 until array.length()) {
                    val point = array.optJSONObject(i) ?: continue
                    val x = point.optDouble("x", Double.NaN).toFloat()
                    val y = point.optDouble("y", Double.NaN).toFloat()
                    if (x.isFinite() && y.isFinite()) add(x to y)
                }
            }
        }

        private fun readPoint(value: JSONObject?): Pair<Float, Float>? {
            if (value == null) return null
            val x = value.optDouble("x", Double.NaN).toFloat()
            val y = value.optDouble("y", Double.NaN).toFloat()
            return if (x.isFinite() && y.isFinite()) x to y else null
        }
    }

    companion object {
        const val ACTION_START = "com.liquice.pool.action.START"
        const val ACTION_STOP = "com.liquice.pool.action.STOP"
        const val EXTRA_RESULT_CODE = "projectionResultCode"
        const val EXTRA_RESULT_DATA = "projectionResultData"
        const val EXTRA_START_REQUEST_ID = "captureStartRequestId"
        private const val CHANNEL_ID = "liquice_screen_capture"
        private const val NOTIFICATION_ID = 8412
        private const val CAPTURE_MAX_DIMENSION = 960
        private const val FRAME_INTERVAL_NS = 150_000_000L
        private const val FRAME_DIAGNOSTIC_INTERVAL = 60L
        private const val GUIDE_WINDOW_ALPHA = 0.7f

        @Volatile
        private var service: CaptureOverlayService? = null
        @Volatile
        private var hostVisible = true
        @Volatile
        private var active = false
        @Volatile
        private var visionConfiguration: VisionConfiguration? = null
        @Volatile
        private var serviceCreateCount = 0L
        @Volatile
        private var serviceDestroyCount = 0L

        fun attach(instance: CaptureOverlayService) {
            service = instance
        }

        fun detach(instance: CaptureOverlayService) {
            if (service === instance) service = null
        }

        fun updateGuides(json: String?) {
            LiquiceLog.info("Prediction guide update received; empty=${json == null}")
            service?.guideView?.post { service?.guideView?.setGeometry(json) }
        }

        fun clearGuides() {
            updateGuides(null)
        }

        fun isRunning(): Boolean = active

        fun updateVisionConfiguration(configuration: VisionConfiguration) {
            visionConfiguration = configuration
            service?.let { current ->
                current.missingConfigurationLogged = false
                current.guideView?.post { current.guideView?.setGeometry(null) }
            }
        }

        fun isAttached(): Boolean = service != null

        fun lifecycleCounts(): LongArray = longArrayOf(serviceCreateCount, serviceDestroyCount)

        private fun markActive(value: Boolean) {
            active = value
            LiquiceLog.info("Capture session active=$value")
        }

        @JvmStatic
        fun onHostVisibilityChanged(visible: Boolean) {
            hostVisible = visible
            LiquiceLog.info("Capture host visibility changed; visible=$visible (service is not stopped)")
            val current = service ?: return
            current.captureHandler?.post {
                try {
                    current.virtualDisplay?.setSurface(if (visible) null else current.imageReader?.surface)
                    LiquiceLog.info("VirtualDisplay surface updated; visible=$visible")
                } catch (error: IllegalStateException) {
                    LiquiceLog.warn("Capture surface changed after the session ended", error)
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        LiquiceLog.initialize(this)
        attach(this)
        serviceCreateCount++
        LiquiceLog.info("CaptureOverlayService onCreate; foreground capture service attached")
    }
}
