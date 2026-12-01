package com.liquice.pool

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.core.content.FileProvider

class LogExportActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        LiquiceLog.initialize(this)
        LiquiceLog.info("Diagnostic export requested from native UI")
        try {
            val file = LiquiceLog.exportFile(this)
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, "LIQUICE POOL diagnostics")
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri("LIQUICE diagnostics", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(shareIntent, "Export LIQUICE diagnostics"))
        } catch (error: Exception) {
            LiquiceLog.error("Could not export LIQUICE diagnostics", error)
            Toast.makeText(this, "Could not export LIQUICE diagnostics.", Toast.LENGTH_LONG).show()
        } finally {
            finish()
        }
    }
}
