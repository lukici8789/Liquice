package com.liquice.pool

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.provider.Settings
import android.os.Build
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import android.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

@CapacitorPlugin(name = "LiquiceOverlay")
class LiquiceOverlayPlugin : Plugin() {
    override fun load() {
        instance = this
    }

    override fun handleOnDestroy() {
        if (instance === this) instance = null
        super.handleOnDestroy()
    }

    @PluginMethod
    fun logWebError(call: PluginCall) {
        val message = call.getString("message") ?: "JavaScript runtime error without a message"
        LiquiceLog.error("WebView JavaScript error: $message")
        call.resolve()
    }

    @PluginMethod
    fun logDiagnostic(call: PluginCall) {
        val message = call.getString("message") ?: "JavaScript diagnostic without a message"
        LiquiceLog.info("Web runtime: $message")
        call.resolve()
    }

    @PluginMethod
    fun exportDiagnostics(call: PluginCall) {
        LiquiceLog.info("Diagnostics export launched from the LIQUICE UI")
        try {
            context.startActivity(
                Intent(context, LogExportActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            call.resolve()
        } catch (error: Exception) {
            LiquiceLog.error("Could not launch diagnostics export activity", error)
            call.reject("Could not export LIQUICE diagnostics.", error)
        }
    }

    @PluginMethod
    fun requestOverlayPermission(call: PluginCall) {
        LiquiceLog.info("Overlay permission requested; granted=${canDrawOverlays()}")
        if (canDrawOverlays()) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}"),
        )
        startActivityForResult(call, intent, "overlayPermissionResult")
    }

    @ActivityCallback
    @Suppress("UNUSED_PARAMETER")
    fun overlayPermissionResult(call: PluginCall, result: ActivityResult) {
        val granted = canDrawOverlays()
        LiquiceLog.info("Overlay permission result; granted=$granted")
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun startCapture(call: PluginCall) {
        LiquiceLog.info("Screen capture permission requested")
        if (!canDrawOverlays()) {
            LiquiceLog.warn("Screen capture request rejected; overlay permission is missing")
            call.resolve(JSObject().put("granted", false).put("reason", "overlay-permission-required"))
            return
        }
        if (CaptureOverlayService.isRunning()) {
            LiquiceLog.info("Screen capture already active; reusing the current session")
            call.resolve(JSObject().put("granted", true))
            return
        }
        if (!beginCapturePermissionRequest()) {
            LiquiceLog.warn("Screen capture request ignored; another permission request is pending")
            call.resolve(JSObject().put("granted", false).put("reason", "capture-request-pending"))
            return
        }
        val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        try {
            startActivityForResult(call, manager.createScreenCaptureIntent(), "capturePermissionResult")
        } catch (error: Exception) {
            finishCapturePermissionRequest()
            LiquiceLog.error("MediaProjection consent activity could not be opened", error)
            call.reject("Could not request screen-capture permission.", error)
        }
    }

    @ActivityCallback
    fun capturePermissionResult(call: PluginCall, result: ActivityResult) {
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            finishCapturePermissionRequest()
            LiquiceLog.warn("Screen capture permission denied or returned no token; resultCode=${result.resultCode}")
            call.resolve(JSObject().put("granted", false).put("reason", "screen-capture-denied"))
            return
        }

        val requestId = UUID.randomUUID().toString()
        pendingCaptureCalls[requestId] = call
        val intent = Intent(context, CaptureOverlayService::class.java).apply {
            action = CaptureOverlayService.ACTION_START
            putExtra(CaptureOverlayService.EXTRA_RESULT_CODE, result.resultCode)
            putExtra(CaptureOverlayService.EXTRA_RESULT_DATA, data)
            putExtra(CaptureOverlayService.EXTRA_START_REQUEST_ID, requestId)
        }
        try {
            LiquiceLog.info("Starting foreground capture service for request=$requestId")
            ContextCompat.startForegroundService(context, intent)
        } catch (error: Exception) {
            pendingCaptureCalls.remove(requestId)
            finishCapturePermissionRequest()
            LiquiceLog.error("Foreground capture service could not be started", error)
            call.reject("Could not start the screen-capture service.", error)
        }
    }

    @PluginMethod
    fun stopCapture(call: PluginCall) {
        LiquiceLog.info("Screen capture stop requested")
        context.stopService(Intent(context, CaptureOverlayService::class.java))
        CaptureOverlayService.clearGuides()
        call.resolve()
    }

    @PluginMethod
    fun setGuides(call: PluginCall) {
        val geometry = call.data.optJSONObject("geometry")
        LiquiceLog.info("Prediction guide update requested; empty=${geometry == null}")
        CaptureOverlayService.updateGuides(geometry?.toString())
        call.resolve()
    }

    private fun canDrawOverlays(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    companion object {
        private val pendingCaptureCalls = ConcurrentHashMap<String, PluginCall>()

        @Volatile
        private var instance: LiquiceOverlayPlugin? = null

        @Volatile
        private var capturePermissionRequestPending = false

        @Synchronized
        private fun beginCapturePermissionRequest(): Boolean {
            if (capturePermissionRequestPending) return false
            capturePermissionRequestPending = true
            return true
        }

        @Synchronized
        private fun finishCapturePermissionRequest() {
            capturePermissionRequestPending = false
        }

        fun reportCaptureStart(requestId: String?, started: Boolean, reason: String? = null) {
            finishCapturePermissionRequest()
            if (requestId == null) return
            val call = pendingCaptureCalls.remove(requestId) ?: return
            val result = JSObject().put("granted", started)
            if (!started) result.put("reason", reason ?: "capture-service-start-failed")
            LiquiceLog.info("Capture service start result=$started request=$requestId")
            call.resolve(result)
        }

        fun publishFrame(dataUrl: String, frameId: Long, timestampMs: Long) {
            val plugin = instance ?: return
            if (frameId % 60L == 0L) {
                LiquiceLog.info("Publishing captured frame to WebView; frameId=$frameId")
            }
            val event = JSObject()
                .put("dataUrl", dataUrl)
                .put("frameId", frameId)
                .put("captureTimestampMs", timestampMs)
            plugin.activity.runOnUiThread {
                plugin.notifyListeners("screenFrame", event)
            }
        }

        fun encodeJpeg(bytes: ByteArray): String =
            "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}
