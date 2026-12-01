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
    fun requestOverlayPermission(call: PluginCall) {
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
        call.resolve(JSObject().put("granted", canDrawOverlays()))
    }

    @PluginMethod
    fun startCapture(call: PluginCall) {
        if (!canDrawOverlays()) {
            call.resolve(JSObject().put("granted", false).put("reason", "overlay-permission-required"))
            return
        }
        val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        startActivityForResult(call, manager.createScreenCaptureIntent(), "capturePermissionResult")
    }

    @ActivityCallback
    fun capturePermissionResult(call: PluginCall, result: ActivityResult) {
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(JSObject().put("granted", false).put("reason", "screen-capture-denied"))
            return
        }

        val intent = Intent(context, CaptureOverlayService::class.java).apply {
            action = CaptureOverlayService.ACTION_START
            putExtra(CaptureOverlayService.EXTRA_RESULT_CODE, result.resultCode)
            putExtra(CaptureOverlayService.EXTRA_RESULT_DATA, data)
        }
        try {
            ContextCompat.startForegroundService(context, intent)
            call.resolve(JSObject().put("granted", true))
        } catch (error: Exception) {
            call.reject("Could not start the screen-capture service.", error)
        }
    }

    @PluginMethod
    fun stopCapture(call: PluginCall) {
        context.stopService(Intent(context, CaptureOverlayService::class.java))
        CaptureOverlayService.clearGuides()
        call.resolve()
    }

    @PluginMethod
    fun setGuides(call: PluginCall) {
        val geometry = call.data.optJSONObject("geometry")
        CaptureOverlayService.updateGuides(geometry?.toString())
        call.resolve()
    }

    private fun canDrawOverlays(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    companion object {
        @Volatile
        private var instance: LiquiceOverlayPlugin? = null

        fun publishFrame(dataUrl: String, frameId: Long, timestampMs: Long) {
            val plugin = instance ?: return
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
