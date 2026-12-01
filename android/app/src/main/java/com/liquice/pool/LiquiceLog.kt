package com.liquice.pool

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object LiquiceLog {
    private const val TAG = "LIQUICE"
    private const val MAX_LOG_BYTES = 1024 * 1024L
    private val lock = Any()
    private val writer = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "LiquiceDiagnostics").apply { isDaemon = true }
    }
    @Volatile
    private var logFile: File? = null
    private val timestampFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US)

    @JvmStatic
    fun info(message: String) {
        record(Log.INFO, message)
    }

    @JvmStatic
    @JvmOverloads
    fun warn(message: String, error: Throwable? = null) {
        record(Log.WARN, message, error)
    }

    @JvmStatic
    @JvmOverloads
    fun error(message: String, error: Throwable? = null) {
        record(Log.ERROR, message, error)
    }

    @JvmStatic
    fun initialize(context: Context) {
        val directory = File(context.applicationContext.filesDir, "diagnostics")
        if (!directory.exists() && !directory.mkdirs()) {
            Log.e(TAG, timestamp("Could not create persistent diagnostics directory."))
            return
        }
        logFile = File(directory, "liquice.log")
    }

    fun exportFile(context: Context): File {
        initialize(context)
        val source = logFile ?: throw IllegalStateException("Persistent LIQUICE diagnostics are unavailable.")
        writer.submit {}.get(3, TimeUnit.SECONDS)
        val directory = source.parentFile
            ?: throw IllegalStateException("Persistent LIQUICE diagnostics directory is unavailable.")
        val export = File(directory, "liquice-export.txt")
        synchronized(lock) {
            val previous = File(directory, "liquice.previous.log")
            export.writeText(
                buildString {
                    if (previous.isFile) append(previous.readText())
                    if (source.isFile) append(source.readText())
                },
            )
        }
        return export
    }

    private fun record(priority: Int, message: String, error: Throwable? = null) {
        val safeMessage = redact(message)
        val trace = error?.let(::stackTrace)?.let(::redact)
        val text = synchronized(timestampFormat) { timestampFormat.format(Date()) }
        val record = "[$text][${SystemClock.elapsedRealtime()}ms] $safeMessage" +
            (trace?.let { "\n$it" } ?: "")
        when (priority) {
            Log.INFO -> Log.i(TAG, record.take(4_000))
            Log.WARN -> Log.w(TAG, record.take(4_000))
            else -> Log.e(TAG, record.take(4_000))
        }
        try {
            writer.execute { append(record) }
        } catch (rejected: RuntimeException) {
            Log.e(TAG, timestamp("Could not queue persistent diagnostics: ${redact(rejected.message.orEmpty())}"))
        }
    }

    private fun append(record: String) {
        val file = logFile ?: return
        try {
            synchronized(lock) {
                if (file.length() + record.length > MAX_LOG_BYTES) {
                    val previous = File(file.parentFile, "liquice.previous.log")
                    if (previous.exists() && !previous.delete()) {
                        Log.w(TAG, timestamp("Could not remove the previous diagnostics log."))
                    }
                    if (file.exists() && !file.renameTo(previous)) {
                        Log.w(TAG, timestamp("Could not rotate the diagnostics log."))
                    }
                }
                file.appendText("$record\n")
            }
        } catch (error: Exception) {
            Log.e(TAG, timestamp("Could not persist LIQUICE diagnostics: ${redact(error.message.orEmpty())}"))
        }
    }

    private fun stackTrace(error: Throwable): String =
        StringWriter().also { writer -> error.printStackTrace(PrintWriter(writer)) }.toString()

    private fun redact(value: String): String =
        value
            .replace(
                Regex("(?i)((?:authorization|api[_-]?key|token|secret|password)\\s*[:=]\\s*)(?:bearer\\s+)?[^\\s,\\\"']+"),
                "$1[redacted]",
            )
            .replace(Regex("(https?://[^\\s?]+)\\?[^\\s]+", RegexOption.IGNORE_CASE), "$1?[redacted]")
            .take(20_000)

    private fun timestamp(message: String): String {
        val date = synchronized(timestampFormat) { timestampFormat.format(Date()) }
        return "[$date][${SystemClock.elapsedRealtime()}ms] ${redact(message)}"
    }
}
