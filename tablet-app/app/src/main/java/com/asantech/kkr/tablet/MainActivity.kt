package com.asantech.kkr.tablet

import android.annotation.SuppressLint
import android.content.Context
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import androidx.appcompat.app.AppCompatActivity

/**
 * KKR Tablet POS — the tablet app for waiters, section staff, cashiers
 * and every other POS account. It is NOT a browser: a full-screen app
 * that loads the POS from the till PC over the restaurant LAN
 * (same Wi-Fi, no internet). First run asks for the till PC address
 * once and remembers it; every account logs in through the POS login
 * and lands on its own role screens (waiter / section / till / owner).
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var setupLayout: LinearLayout
    private lateinit var errorLayout: LinearLayout
    private lateinit var hostInput: EditText

    private val prefs by lazy { getSharedPreferences("kkr_tablet", Context.MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webview)
        setupLayout = findViewById(R.id.setup_layout)
        errorLayout = findViewById(R.id.error_layout)
        hostInput = findViewById(R.id.host_input)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // POS offline queue lives in localStorage
            databaseEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                // Only main-page failures matter; sub-resource errors are noise.
                if (request?.isForMainFrame == true) {
                    showError()
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                errorLayout.visibility = View.GONE
                setupLayout.visibility = View.GONE
                webView.visibility = View.VISIBLE
            }
        }

        findViewById<Button>(R.id.connect_button).setOnClickListener {
            val host = normalizeHost(hostInput.text.toString())
            if (host.isNotEmpty()) {
                prefs.edit().putString(KEY_TILL_HOST, host).apply()
                loadPos(host)
            }
        }
        findViewById<Button>(R.id.retry_button).setOnClickListener {
            val host = prefs.getString(KEY_TILL_HOST, "") ?: ""
            if (host.isNotEmpty()) loadPos(host) else showSetup()
        }
        findViewById<Button>(R.id.change_address_button).setOnClickListener { showSetup() }

        val saved = prefs.getString(KEY_TILL_HOST, "") ?: ""
        if (saved.isEmpty()) showSetup() else loadPos(saved)
    }

    private fun loadPos(host: String) {
        errorLayout.visibility = View.GONE
        setupLayout.visibility = View.GONE
        webView.visibility = View.VISIBLE
        webView.loadUrl("http://$host:3000/login")
    }

    private fun showSetup() {
        webView.visibility = View.GONE
        errorLayout.visibility = View.GONE
        setupLayout.visibility = View.VISIBLE
        hostInput.setText(prefs.getString(KEY_TILL_HOST, "") ?: "")
    }

    private fun showError() {
        webView.visibility = View.GONE
        setupLayout.visibility = View.GONE
        errorLayout.visibility = View.VISIBLE
    }

    /** Accept "192.168.1.11", "http://192.168.1.11", "192.168.1.11:3000" etc. */
    private fun normalizeHost(raw: String): String {
        var h = raw.trim()
        h = h.removePrefix("http://").removePrefix("https://")
        h = h.substringBefore("/").substringBefore(":")
        return h.trim()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.visibility == View.VISIBLE && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    companion object {
        private const val KEY_TILL_HOST = "till_host"
    }
}
