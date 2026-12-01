package com.liquice.pool

import android.os.SystemClock
import android.util.Log

object LiquiceLog {
    private const val TAG = "LIQUICE"

    @JvmStatic
    fun info(message: String) {
        Log.i(TAG, timestamp(message))
    }

    @JvmStatic
    @JvmOverloads
    fun warn(message: String, error: Throwable? = null) {
        if (error == null) Log.w(TAG, timestamp(message)) else Log.w(TAG, timestamp(message), error)
    }

    @JvmStatic
    @JvmOverloads
    fun error(message: String, error: Throwable? = null) {
        if (error == null) Log.e(TAG, timestamp(message)) else Log.e(TAG, timestamp(message), error)
    }

    private fun timestamp(message: String): String =
        "[${SystemClock.elapsedRealtime()}ms] $message"
}
