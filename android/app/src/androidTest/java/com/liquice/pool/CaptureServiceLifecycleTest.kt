package com.liquice.pool

import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CaptureServiceLifecycleTest {
    @Test
    fun rejectedProjectionStartsStopAndAllowASecondServiceInstance() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        repeat(2) {
            val before = CaptureOverlayService.lifecycleCounts()
            val intent = Intent(context, CaptureOverlayService::class.java).apply {
                action = CaptureOverlayService.ACTION_START
                putExtra(CaptureOverlayService.EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            }
            context.startService(intent)

            val deadline = SystemClock.elapsedRealtime() + TIMEOUT_MS
            var counts = CaptureOverlayService.lifecycleCounts()
            while (
                SystemClock.elapsedRealtime() < deadline &&
                (counts[0] <= before[0] || counts[1] <= before[1])
            ) {
                SystemClock.sleep(POLL_INTERVAL_MS)
                counts = CaptureOverlayService.lifecycleCounts()
            }

            assertTrue("Service was not created and destroyed.", counts[0] > before[0] && counts[1] > before[1])
            assertFalse("Stopped service remains attached.", CaptureOverlayService.isAttached())
            assertFalse("Rejected projection was marked active.", CaptureOverlayService.isRunning())
        }
    }

    private companion object {
        const val TIMEOUT_MS = 5_000L
        const val POLL_INTERVAL_MS = 20L
    }
}
