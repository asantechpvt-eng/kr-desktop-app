package com.asantech.kkr.tablet

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.google.zxing.integration.android.IntentIntegrator
import com.google.zxing.integration.android.IntentResult
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.net.URL

/**
 * KKR Tablet POS — the tablet app for waiters, section staff, cashiers
 * and every other POS account. It is NOT a browser: a full-screen app
 * that loads the POS from the till PC over the restaurant LAN
 * (same Wi-Fi, no internet). Every account logs in through the POS
 * login and lands on its own role screens (waiter / section / till /
 * owner).
 *
 * PERMANENT AUTO-CONNECT (owner, Nov 27: "tablet hmesha auto permanent
 * connect rhyn chahye — tablet on off hon, pc on off ho phr b permanent
 * connect rhyn"; standing Nov 23 rule: if the router gives the till PC
 * a new IP, the tablet must find it again by itself — no re-scan, no
 * re-pairing, no re-typing):
 *
 *  - The till is found by UDP broadcast discovery (probe
 *    "KKR-TILL-DISCOVER" to :47474; the desktop shell answers
 *    "KKR-TILL-HERE:<port>:<install-id>" and also announces the
 *    same string by broadcast every few seconds). The install-id
 *    is the till's stable identity: once paired, only replies
 *    carrying OUR till's id are followed, so an IP change heals
 *    to the same till — never a stranger's. First run needs no
 *    typing at all when the till is on the same LAN; the manual
 *    address entry stays as a fallback.
 *  - QR PAIRING (owner, Nov 28): "QR Scan karein" scans the QR the
 *    till PC shows in Settings -> Tablet Connect (its LAN address)
 *    and connects — for when discovery cannot reach (chained
 *    routers) or a brand-new mobile must be paired. Still no typing.
 *  - Whenever the till is unreachable (a main-frame failure
 *    mid-session because the PC restarted, or no signal at
 *    all), a retry loop probes the saved host every second
 *    and re-runs discovery every 3rd failure — so a changed
 *    till IP heals itself. The moment the till answers, the
 *    POS loads by itself; no tap needed.
 *  - NEVER A DEAD END (owner, Nov 29): on a configured tablet a
 *    dropped net must not replace the POS with the native
 *    recovery screen — the WebView stays alive (the POS's own
 *    offline queue keeps working) and reconnect happens silently
 *    in the background (retry loop + network-return callback).
 *    The native screen is only for a truly unconfigured app.
 *    The POS Connect buttons call KkrTablet.reconnect() for an
 *    immediate attempt; QR scan is first-pairing only.
 *  - NEVER THE BROWSER ERROR PAGE, AND NO NATIVE SCREEN
 *    EITHER (owner, Dec 3 2026 — permanent solution, reworked
 *    same day): the POS screen itself must stay as it is —
 *    no "Webpage not available" page, and no native
 *    "connecting" screen replacing it. Loading is
 *    PROBE-FIRST: the WebView is only told to load when the
 *    till has just answered a probe, so a doomed load is
 *    never even attempted. While the till is unreachable
 *    nothing navigates: mid-session the working POS screen
 *    stays exactly as it was; on a cold open nothing has
 *    loaded yet and the POS loads the instant the till
 *    answers. The retry loop keeps trying by itself, so
 *    Wi-Fi returning reconnects with no manual step — and
 *    the connection can never get stuck (the PageState
 *    machine below guarantees the retry loop can never be
 *    killed by a stray error page). No uninstall/reinstall
 *    recovery ever again.
 *  - After a mid-session drop, the page the user was on is reloaded
 *    (lastUrl). WebView cookies persist, and the till's AUTH_SECRET
 *    is stable across restarts, so the login survives a PC restart.
 *
 * Known limit: UDP broadcast does not cross NAT/router boundaries —
 * discovery works on the same subnet (the normal one-router
 * restaurant LAN). Across chained routers the saved address +
 * auto-retry still apply; only auto-discovery is same-subnet.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var setupLayout: LinearLayout
    private lateinit var hostInput: EditText
    private lateinit var setupStatus: TextView

    private val prefs by lazy { getSharedPreferences("kkr_tablet", Context.MODE_PRIVATE) }
    private val handler = Handler(Looper.getMainLooper())

    /** True while the auto-retry/discovery loop is running. */
    private var retrying = false

    /** Consecutive failed probes of the saved host (discovery every 3rd). */
    private var failCount = 0

    /**
     * What the WebView is showing right now (owner, Dec 3 2026 —
     * PERMANENT solution for the "Webpage not available" dead end):
     *
     *  - LOADING: a POS load we asked for is in flight.
     *  - LOADED: a POS page finished loading fine.
     *  - CONNECTING: the till is unreachable; NO native screen
     *    replaces the POS page — whatever page is displayed
     *    stays exactly as it is (on a cold open nothing has
     *    loaded yet) and the retry loop owns recovery. Loading
     *    is probe-first, so we only leave this state when a
     *    probe has just succeeded.
     *
     * This replaces the old loadHadError flag, whose reset in
     * onPageStarted let the WebView's OWN error page count as a
     * successful load: onPageFinished then stopped the retry
     * loop, and the app sat on "Webpage not available" forever —
     * signal returning changed nothing, only a reinstall (fresh
     * process) recovered. With an explicit state, the error
     * page finishing can never stop recovery: in CONNECTING,
     * onPageFinished is ignored completely.
     */
    private enum class PageState { LOADING, LOADED, CONNECTING }

    // Starts CONNECTING: nothing has loaded yet and the
    // probe-first connect round owns the first load.
    private var pageState = PageState.CONNECTING

    /** Last successfully loaded POS page — reloaded after a mid-session drop. */
    private var lastUrl: String? = null

    /** Guards against overlapping background probe/discovery rounds. */
    private var roundInFlight = false

    /**
     * Background watchdog (owner, Dec 3 2026: "Kisi soort b
     * connection ni tootna chahe tab ka" — the connection must
     * not break in ANY case, no manual step ever). The retry
     * loop above only runs after a main-frame load error or on
     * a native screen; a POS page sitting loaded while the
     * router gives the till a NEW IP never errors a main-frame
     * load, so nothing re-ran discovery and the page retried
     * the dead address forever until a human tapped Connect.
     * The watchdog closes that hole: while the page is loaded
     * it probes the saved till every 15 s; only when the saved
     * address stops answering AND discovery finds OUR till
     * (same install-id) at a different address does it act —
     * save the new address, carry the login cookie over, and
     * reload the page the user was on. Same address or no
     * answer = do nothing (the page's own socket/polling
     * self-heals same-IP drops; a stranger's till is never
     * followed). Zero manual steps in every case.
     */
    private var watchdogInFlight = false

    private val watchdogTick = object : Runnable {
        override fun run() {
            // The retry loop owns recovery while it runs or the
            // setup screen is up; the watchdog only guards the
            // loaded-page case.
            if (!retrying && pageState == PageState.LOADED &&
                setupLayout.visibility != View.VISIBLE
            ) {
                runWatchdogRound()
            }
            handler.postDelayed(this, WATCHDOG_DELAY_MS)
        }
    }

    private fun runWatchdogRound() {
        if (watchdogInFlight || roundInFlight) return
        val host = prefs.getString(KEY_TILL_HOST, "") ?: ""
        if (host.isEmpty()) return
        val port = prefs.getInt(KEY_TILL_PORT, DEFAULT_PORT)
        watchdogInFlight = true
        Thread {
            val reachable = probeTill(host, port)
            val found = if (reachable) null else discoverTill()
            runOnUiThread {
                watchdogInFlight = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (reachable || found == null) return@runOnUiThread
                if (found.first == host) return@runOnUiThread
                // The till's IP changed while the page sat
                // loaded: adopt the new address (identity
                // already verified inside discoverTill), carry
                // the login over, land back on the same page.
                val editor = prefs.edit()
                    .putString(KEY_TILL_HOST, found.first)
                    .putInt(KEY_TILL_PORT, found.second)
                found.third?.takeIf { it.isNotEmpty() }?.let {
                    editor.putString(KEY_TILL_ID, it)
                }
                editor.apply()
                migrateCookies(
                    "http://$host:$port",
                    "http://${found.first}:${found.second}"
                )
                val restored = lastUrl?.replaceFirst(
                    "http://$host:$port",
                    "http://${found.first}:${found.second}"
                )
                if (!restored.isNullOrEmpty() && restored != lastUrl) {
                    loadPosUrl(restored)
                } else {
                    loadPos(found.first, found.second, restore = false)
                }
            }
        }.start()
    }

    /** Fires the moment a network returns — instant reconnect trigger. */
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val retryTick = object : Runnable {
        override fun run() {
            if (!retrying) return
            runConnectRound(manual = false)
            handler.postDelayed(this, RETRY_DELAY_MS)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Permanent connection (owner, Nov 28): keep-alive service
        // (WakeLock + WifiLock) so the connection survives screen
        // off/lock. Battery cost accepted by the owner.
        startKeepAlive()
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webview)
        setupLayout = findViewById(R.id.setup_layout)
        hostInput = findViewById(R.id.host_input)
        setupStatus = findViewById(R.id.setup_status)

        // Login cookies must persist across reloads and app restarts.
        CookieManager.getInstance().setAcceptCookie(true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // POS offline queue lives in localStorage
            databaseEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                // Deliberately NO state reset here (owner, Dec 3
                // 2026): the WebView's own error page also fires
                // onPageStarted, and resetting state there is
                // what let the error page masquerade as a
                // successful POS load and kill the retry loop.
                // State changes only in loadPosUrl (LOADING),
                // onReceivedError (CONNECTING) and a genuine
                // POS onPageFinished (LOADED).
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                // Only main-page failures matter; sub-resource
                // errors (images, scripts, socket polls) are
                // noise and must never trigger this state.
                if (request?.isForMainFrame == true) {
                    pageState = PageState.CONNECTING
                    // Owner, Dec 3 2026 (permanent solution,
                    // probe-first): loading only ever starts
                    // after a successful probe, so a main-frame
                    // failure here means the connection died
                    // between probe and load. Belt-and-braces:
                    // stop the load, keep whatever page is
                    // displayed (NO native screen replaces the
                    // POS page — owner, Dec 3: "app jasy open
                    // hoti h wo screen rhy"), and let the retry
                    // loop own recovery — it reloads the POS
                    // by itself the moment the till answers.
                    // The error page finishing can never stop
                    // the loop (onPageFinished ignores
                    // CONNECTING) and never becomes lastUrl.
                    // The saved till is never cleared by an
                    // error path (QR scan is once).
                    try {
                        view?.stopLoading()
                    } catch (e: Exception) {
                        // ignore
                    }
                    startRetryLoop()
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                // In CONNECTING this callback is the WebView's
                // error page finishing — ignore it completely:
                // it must never stop the retry loop and never
                // become lastUrl. Recovery happens only through
                // the retry loop's probe success -> loadPos.
                if (pageState == PageState.CONNECTING) return
                if (url.isNullOrEmpty() || url == "about:blank") return
                pageState = PageState.LOADED
                lastUrl = url
                stopRetryLoop()
                setupLayout.visibility = View.GONE
                webView.visibility = View.VISIBLE
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                // Owner, Dec 3 2026 (probe-first): while the
                // till is unreachable, a main-frame navigation
                // to the till would replace the working POS
                // screen with the WebView's "Webpage not
                // available" page. Block it — the current
                // page stays exactly as it is and the retry
                // loop loads the POS by itself the moment the
                // till answers. Only ever blocks while
                // CONNECTING and only for the saved till's own
                // origin; normal operation (LOADED) and our
                // own loadUrl calls (which never pass through
                // here) are untouched.
                if (pageState == PageState.CONNECTING) {
                    val uri = request?.url
                    val host = prefs.getString(KEY_TILL_HOST, "") ?: ""
                    val port = prefs.getInt(KEY_TILL_PORT, DEFAULT_PORT)
                    if (uri != null && host.isNotEmpty() &&
                        uri.host == host && uri.port == port
                    ) {
                        startRetryLoop()
                        return true
                    }
                }
                return false
            }
        }

        // JS bridge for the POS pages (owner, Nov 29 2026): the
        // in-account Connect button calls KkrTablet.connect().
        webView.addJavascriptInterface(TabletBridge(), "KkrTablet")

        // Owner, Nov 29: the moment a network comes back, try to
        // connect at once — no tap needed (the 1s retry loop is
        // the backstop). Only acts while a load is broken or a
        // native screen is up; a healthy POS is left untouched.
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    runOnUiThread {
                        if (pageState == PageState.CONNECTING ||
                            setupLayout.visibility == View.VISIBLE
                        ) {
                            failCount = 0
                            runConnectRound(manual = true)
                            startRetryLoop()
                        }
                    }
                }
            }
            networkCallback = cb
            cm.registerDefaultNetworkCallback(cb)
        } catch (e: Exception) {
            // Never let the network callback crash the POS.
        }

        findViewById<Button>(R.id.connect_button).setOnClickListener {
            val raw = hostInput.text.toString()
            val host = normalizeHost(raw)
            if (host.isNotEmpty()) {
                val port = extractPort(raw)
                val prevHost = prefs.getString(KEY_TILL_HOST, "") ?: ""
                val prevPort = prefs.getInt(KEY_TILL_PORT, DEFAULT_PORT)
                // Explicit (re)pairing by hand: forget the old
                // till identity — the next discovery round adopts
                // the new till's id.
                prefs.edit()
                    .putString(KEY_TILL_HOST, host)
                    .putInt(KEY_TILL_PORT, port)
                    .remove(KEY_TILL_ID)
                    .apply()
                // If the address changed, carry the login over
                // and point lastUrl at the new host, so the
                // probe-first round below lands back on the
                // same page (same as the QR path).
                if (prevHost.isNotEmpty() && (host != prevHost || port != prevPort)) {
                    migrateCookies("http://$prevHost:$prevPort", "http://$host:$port")
                    val rewritten = lastUrl?.replaceFirst(
                        "http://$prevHost:$prevPort",
                        "http://$host:$port"
                    )
                    lastUrl = if (!rewritten.isNullOrEmpty() && rewritten != lastUrl) {
                        rewritten
                    } else {
                        null
                    }
                }
                // Probe-first (owner, Dec 3 2026): never load
                // blind — the round probes the till and loads
                // the POS the moment it answers.
                failCount = 0
                runConnectRound(manual = true)
                startRetryLoop()
            }
        }
        // QR pairing (owner, Nov 28): scan the QR shown on the till
        // PC (Settings -> Tablet Connect) — no address typing.
        findViewById<Button>(R.id.scan_qr_button).setOnClickListener { startQrScan() }

        // In-app update (owner, Nov 28): manual check from the
        // setup screen; the automatic check below runs once
        // per process and only speaks up if a newer APK exists.
        findViewById<Button>(R.id.update_check_button).setOnClickListener {
            UpdateChecker.check(this, manual = true)
        }

        val saved = prefs.getString(KEY_TILL_HOST, "") ?: ""
        if (saved.isEmpty()) {
            showSetup()
            startRetryLoop() // discovery rounds run until a till answers
        } else {
            // Probe-first (owner, Dec 3 2026): do NOT load
            // blind. The connect round probes the saved till
            // (discovery too, in case its IP changed) and
            // loads the POS the instant it answers. With no
            // signal nothing loads yet — no error page, no
            // native screen — and the POS appears by itself
            // when signal returns.
            runConnectRound(manual = true)
            startRetryLoop()
        }

        // Background watchdog (owner, Dec 3 2026): guards the
        // loaded-page case the retry loop cannot see (till IP
        // change while the page sits loaded). Runs for the
        // process lifetime; skips itself while the retry loop
        // or a native screen owns recovery.
        handler.postDelayed(watchdogTick, WATCHDOG_DELAY_MS)

        // Battery-optimization exemption (owner, Dec 3 2026):
        // aggressive OEM battery savers can kill even a
        // foreground service. Ask ONCE (system dialog); after
        // that the keep-alive locks hold on every ROM.
        requestBatteryExemptionOnce()

        UpdateChecker.check(this, manual = false)
    }

    override fun onResume() {
        super.onResume()
        // Keep-alive service must be up (no-op if already running).
        startKeepAlive()
        // Safety net: if we came back while the till is
        // unreachable (CONNECTING) or on the setup screen, make
        // sure the auto-retry loop is running and try once
        // right away (no-op if the loop already is). A healthy
        // loaded POS is left untouched.
        if (pageState == PageState.CONNECTING ||
            setupLayout.visibility == View.VISIBLE
        ) {
            failCount = 0
            runConnectRound(manual = true)
            startRetryLoop()
        }
    }

    /** Start the keep-alive foreground service (locks held there). */
    private fun startKeepAlive() {
        try {
            val intent = android.content.Intent(this, KeepAliveService::class.java)
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        } catch (e: Exception) {
            // Never let the keep-alive service crash the POS.
        }
    }

    override fun onPause() {
        super.onPause()
        // Persist login cookies NOW (owner, Dec 3 2026): if
        // Android kills the process while locked, the session
        // cookie must already be on disk — reopening the app
        // then lands signed-in, never on a login form.
        try {
            CookieManager.getInstance().flush()
        } catch (e: Exception) {
            // ignore
        }
    }

    /**
     * Ask once for the battery-optimization exemption so OEM
     * battery savers cannot kill the keep-alive service. The
     * system dialog is shown at most once per install; if the
     * exemption is already granted nothing is shown.
     */
    private fun requestBatteryExemptionOnce() {
        try {
            if (prefs.getBoolean(KEY_BATTERY_ASKED, false)) return
            val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
            if (pm.isIgnoringBatteryOptimizations(packageName)) {
                prefs.edit().putBoolean(KEY_BATTERY_ASKED, true).apply()
                return
            }
            prefs.edit().putBoolean(KEY_BATTERY_ASKED, true).apply()
            val intent = android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                android.net.Uri.parse("package:$packageName")
            )
            startActivity(intent)
        } catch (e: Exception) {
            // Never let the exemption request crash the POS.
        }
    }

    override fun onDestroy() {
        stopRetryLoop()
        handler.removeCallbacks(watchdogTick)
        try {
            val cb = networkCallback
            if (cb != null) {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                cm.unregisterNetworkCallback(cb)
            }
        } catch (e: Exception) {
            // ignore
        }
        super.onDestroy()
    }

    // ------------------------------------------------------------------
    // Auto-retry + discovery loop
    // ------------------------------------------------------------------

    private fun startRetryLoop() {
        if (retrying) return
        retrying = true
        handler.post(retryTick)
    }

    private fun stopRetryLoop() {
        retrying = false
        handler.removeCallbacks(retryTick)
    }

    /**
     * One connect round on a background thread: probe the saved host;
     * if it does not answer, run a discovery round (every round when
     * no host is saved or on a manual retry, every 3rd failure
     * otherwise). On success the POS loads by itself.
     */
    private fun runConnectRound(manual: Boolean) {
        if (roundInFlight) return
        roundInFlight = true
        val host = prefs.getString(KEY_TILL_HOST, "") ?: ""
        val port = prefs.getInt(KEY_TILL_PORT, DEFAULT_PORT)
        Thread {
            var reachable = false
            var found: Triple<String, Int, String?>? = null
            if (host.isNotEmpty()) {
                reachable = probeTill(host, port)
            }
            if (!reachable) {
                val shouldDiscover = host.isEmpty() || manual || (failCount + 1) % 3 == 0
                if (shouldDiscover) {
                    found = discoverTill()
                }
            }
            runOnUiThread {
                roundInFlight = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                val foundTill = found
                when {
                    reachable -> {
                        failCount = 0
                        stopRetryLoop()
                        loadPos(host, port, restore = true)
                    }
                    foundTill != null -> {
                        failCount = 0
                        val editor = prefs.edit()
                            .putString(KEY_TILL_HOST, foundTill.first)
                            .putInt(KEY_TILL_PORT, foundTill.second)
                        // Adopt the till's identity on first pairing
                        // (later replies must match it — see
                        // discoverTill).
                        foundTill.third?.takeIf { it.isNotEmpty() }?.let {
                            editor.putString(KEY_TILL_ID, it)
                        }
                        editor.apply()
                        stopRetryLoop()
                        if (host.isNotEmpty() && foundTill.first != host) {
                            // The till's IP changed (owner, Nov 29:
                            // permanent connection, no re-scan).
                            // Cookies are per-host, so carry the
                            // login over to the new address and
                            // land back on the page the user was
                            // on; if the cookie copy does not take,
                            // the POS simply shows its login page.
                            migrateCookies(
                                "http://$host:$port",
                                "http://${foundTill.first}:${foundTill.second}"
                            )
                            val restored = lastUrl?.replaceFirst(
                                "http://$host:$port",
                                "http://${foundTill.first}:${foundTill.second}"
                            )
                            if (!restored.isNullOrEmpty() && restored != lastUrl) {
                                loadPosUrl(restored)
                            } else {
                                loadPos(foundTill.first, foundTill.second, restore = false)
                            }
                        } else if (host.isNotEmpty() && foundTill.first == host) {
                            // Same till address rediscovered — back
                            // to the page the user was on, still
                            // signed in.
                            loadPos(foundTill.first, foundTill.second, restore = true)
                        } else {
                            loadPos(foundTill.first, foundTill.second, restore = false)
                        }
                    }
                    else -> {
                        failCount++
                        updateStatusText()
                    }
                }
            }
        }.start()
    }

    /** True if anything HTTP answers at host:port (the POS server is up). */
    private fun probeTill(host: String, port: Int): Boolean {
        return try {
            val conn = URL("http://$host:$port/login").openConnection() as HttpURLConnection
            conn.connectTimeout = 2000
            conn.readTimeout = 2000
            conn.requestMethod = "GET"
            conn.instanceFollowRedirects = false
            val code = conn.responseCode
            conn.disconnect()
            code > 0
        } catch (e: Exception) {
            false
        }
    }

    /**
     * Broadcast the discovery probe on the LAN and wait for a till to
     * answer "KKR-TILL-HERE:<port>[:<till-id>]". The till also
     * announces the same string by broadcast every few seconds, so
     * the socket binds the discovery port (reuseAddress) to hear
     * announcements as well as probe replies — an ephemeral port
     * is the fallback if the bind fails. Identity (owner, Nov 29):
     * once paired, only replies carrying OUR till's id are followed
     * — a different till answering on the LAN is ignored, and our
     * till is found by identity even after the router changes its
     * IP. A reply without an id (older till build) is still
     * accepted. Returns (ip, port, tillId?) or null. UDP broadcast
     * does not cross NAT/router boundaries — same-subnet LAN only.
     */
    private fun discoverTill(): Triple<String, Int, String?>? {
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        // Many Android devices drop broadcast packets unless a
        // MulticastLock is held — hold one for the discovery round.
        val lock = wifi?.createMulticastLock("kkr-discovery")
        lock?.setReferenceCounted(false)
        val storedId = prefs.getString(KEY_TILL_ID, "") ?: ""
        var socket: DatagramSocket? = null
        try {
            lock?.acquire()
            socket = try {
                DatagramSocket(null).apply {
                    reuseAddress = true
                    bind(InetSocketAddress(DISCOVERY_PORT))
                }
            } catch (e: Exception) {
                DatagramSocket()
            }
            socket.broadcast = true
            socket.soTimeout = 600
            val probe = DISCOVERY_PROBE.toByteArray(Charsets.UTF_8)
            val target = InetAddress.getByName("255.255.255.255")
            val sendPacket = DatagramPacket(probe, probe.size, target, DISCOVERY_PORT)
            val deadline = System.currentTimeMillis() + DISCOVERY_WINDOW_MS
            val buf = ByteArray(256)
            while (System.currentTimeMillis() < deadline) {
                socket.send(sendPacket)
                try {
                    val recvPacket = DatagramPacket(buf, buf.size)
                    socket.receive(recvPacket)
                    val msg = String(recvPacket.data, 0, recvPacket.length, Charsets.UTF_8).trim()
                    if (msg.startsWith(REPLY_PREFIX)) {
                        val parts = msg.removePrefix(REPLY_PREFIX).trim().split(":")
                        val port = parts.getOrNull(0)?.trim()?.toIntOrNull() ?: DEFAULT_PORT
                        val tillId = parts.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }
                        if (storedId.isNotEmpty() && tillId != null && tillId != storedId) {
                            // Not our till — keep listening for ours.
                            continue
                        }
                        val ip = recvPacket.address?.hostAddress
                        if (!ip.isNullOrEmpty()) return Triple(ip, port, tillId)
                    }
                } catch (e: SocketTimeoutException) {
                    // No reply yet — send again (UDP is lossy).
                }
            }
            return null
        } catch (e: Exception) {
            return null
        } finally {
            try {
                socket?.close()
            } catch (e: Exception) {
                // ignore
            }
            try {
                if (lock?.isHeld == true) lock.release()
            } catch (e: Exception) {
                // ignore
            }
        }
    }

    // ------------------------------------------------------------------
    // Screens
    // ------------------------------------------------------------------

    private fun loadPos(host: String, port: Int, restore: Boolean) {
        // After a mid-session drop, go back to the page the user was
        // on — the login cookie is still valid (the till's
        // AUTH_SECRET never changes), so no re-login is needed.
        val url = if (restore && !lastUrl.isNullOrEmpty()) lastUrl!! else "http://$host:$port/login"
        loadPosUrl(url)
    }

    private fun loadPosUrl(url: String) {
        setupLayout.visibility = View.GONE
        webView.visibility = View.VISIBLE
        pageState = PageState.LOADING
        webView.loadUrl(url)
    }

    /**
     * Copy cookies from one origin to another (owner, Nov 29): when
     * the router gives the till PC a new IP, the login cookie lives
     * under the OLD host — copying it to the new host keeps the
     * user signed in across the address change. Best-effort: if
     * anything fails, the POS shows its login page on the new
     * address (the app has still reconnected by itself).
     */
    private fun migrateCookies(fromOrigin: String, toOrigin: String) {
        try {
            val cm = CookieManager.getInstance()
            val cookies = cm.getCookie(fromOrigin) ?: return
            for (c in cookies.split(";")) {
                val trimmed = c.trim()
                if (trimmed.isNotEmpty()) cm.setCookie(toOrigin, trimmed)
            }
            cm.flush()
        } catch (e: Exception) {
            // Never let cookie migration crash the POS.
        }
    }

    private fun showSetup() {
        webView.visibility = View.GONE
        setupLayout.visibility = View.VISIBLE
        hostInput.setText(prefs.getString(KEY_TILL_HOST, "") ?: "")
        updateStatusText()
    }

    // NOTE (owner, Dec 3 2026): there is deliberately NO native
    // "connecting"/error screen anymore. On a configured tablet
    // the POS page itself stays on screen while the till is
    // unreachable (probe-first loading + the retry loop own
    // recovery); the setup screen above is only for a truly
    // unconfigured app (first pairing).

    private fun updateStatusText() {
        if (setupLayout.visibility == View.VISIBLE) {
            setupStatus.text = if (failCount == 0) {
                getString(R.string.setup_searching)
            } else {
                getString(R.string.setup_not_found)
            }
        }
    }

    // ------------------------------------------------------------------
    // Address helpers
    // ------------------------------------------------------------------

    /** Accept "192.168.1.11", "http://192.168.1.11", "192.168.1.11:3000" etc. */
    private fun normalizeHost(raw: String): String {
        var h = raw.trim()
        h = h.removePrefix("http://").removePrefix("https://")
        h = h.substringBefore("/").substringBefore(":")
        return h.trim()
    }

    /** Port from a manually typed address ("192.168.1.11:3000"), else the default. */
    private fun extractPort(raw: String): Int {
        val afterScheme = raw.trim().removePrefix("http://").removePrefix("https://")
        val authority = afterScheme.substringBefore("/")
        val portPart = authority.substringAfter(":", "")
        return portPart.toIntOrNull() ?: DEFAULT_PORT
    }

    // ------------------------------------------------------------------
    // QR pairing (owner, Nov 28): the till PC shows a QR of its
    // address (Settings -> Tablet Connect); scanning it connects
    // this tablet — nobody types an IP address.
    // ------------------------------------------------------------------

    private fun startQrScan() {
        IntentIntegrator(this)
            .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setPrompt(getString(R.string.scan_prompt))
            .setBeepEnabled(false)
            .setOrientationLocked(false)
            .initiateScan()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        val result: IntentResult? = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        val contents = result?.contents
        if (!contents.isNullOrEmpty()) {
            val host = normalizeHost(contents)
            if (host.isNotEmpty()) {
                val port = extractPort(contents)
                val prevHost = prefs.getString(KEY_TILL_HOST, "") ?: ""
                val prevPort = prefs.getInt(KEY_TILL_PORT, DEFAULT_PORT)
                // Explicit (re)pairing by QR scan: forget the old
                // till identity — the next discovery round adopts
                // the new till's id. The host itself is saved
                // permanently BEFORE anything loads (owner, Nov 29:
                // a scan must COMPLETE the connection — saved host,
                // keep-alive running, POS loaded — not just open a
                // page).
                prefs.edit()
                    .putString(KEY_TILL_HOST, host)
                    .putInt(KEY_TILL_PORT, port)
                    .remove(KEY_TILL_ID)
                    .apply()
                failCount = 0
                if (prevHost.isNotEmpty() && (host != prevHost || port != prevPort)) {
                    // The till's address changed: carry the login
                    // cookie to the new host and point lastUrl at
                    // the new host, so the probe-first round below
                    // lands back on the same page there. If the
                    // cookie copy does not take, the POS shows its
                    // login page once — the connection is already
                    // saved either way.
                    migrateCookies("http://$prevHost:$prevPort", "http://$host:$port")
                    val rewritten = lastUrl?.replaceFirst(
                        "http://$prevHost:$prevPort",
                        "http://$host:$port"
                    )
                    lastUrl = if (!rewritten.isNullOrEmpty() && rewritten != lastUrl) {
                        rewritten
                    } else {
                        null
                    }
                }
                // Probe-first (owner, Dec 3 2026): never load
                // blind — the round probes the till and loads
                // the POS the moment it answers (back on the
                // page the user was on, still signed in; a
                // first pairing lands on the login page).
                runConnectRound(manual = true)
                startRetryLoop()
                return
            }
        }
        // Cancelled or unreadable — the auto-retry/discovery loop
        // keeps running behind the setup screen.
        super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.visibility == View.VISIBLE && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    /**
     * JS bridge for the POS pages (owner, Nov 29 2026): the
     * in-account Connect button calls KkrTablet.connect() —
     * a FULL scan-and-connect path: the existing QR scanner
     * opens; on a successful scan the till host is saved
     * (same prefs as pre-login pairing) and the POS loads
     * from that host (onActivityResult) — WebView cookies
     * persist, so the user stays logged in, and the
     * keep-alive service holds the connection permanently,
     * exactly as after pre-login pairing. If the scan is
     * cancelled, the POS page is left untouched. Never
     * crashes the POS.
     */
    inner class TabletBridge {
        @JavascriptInterface
        fun connect() {
            try {
                runOnUiThread {
                    try {
                        startQrScan()
                    } catch (e: Exception) {
                        // Never let a bridge call crash the POS.
                    }
                }
            } catch (e: Exception) {
                // ignore
            }
        }

        /**
         * Owner, Nov 29: the Connect button shown at the point
         * of action (waiter Send while disconnected, till
         * popup) triggers an IMMEDIATE reconnect attempt —
         * probe + discovery against the saved till identity.
         * No QR, no re-scan: the saved till is permanent.
         */
        @JavascriptInterface
        fun reconnect() {
            try {
                runOnUiThread {
                    try {
                        failCount = 0
                        runConnectRound(manual = true)
                        startRetryLoop()
                    } catch (e: Exception) {
                        // Never let a bridge call crash the POS.
                    }
                }
            } catch (e: Exception) {
                // ignore
            }
        }

        /**
         * Owner, Nov 29: the visible "Update app" button (POS
         * headers, beside Connect) triggers the update check
         * on demand — manual mode reports either way (dialog
         * when a newer APK exists, a plain "App up to date
         * hai" toast when already on the latest).
         */
        @JavascriptInterface
        fun updateApp() {
            try {
                runOnUiThread {
                    try {
                        UpdateChecker.check(this@MainActivity, manual = true)
                    } catch (e: Exception) {
                        // Never let a bridge call crash the POS.
                    }
                }
            } catch (e: Exception) {
                // ignore
            }
        }

        /**
         * Owner, Nov 29: "Remove connection" — unpair this
         * device. Clears ONLY the saved till connection
         * (host/port/identity) and stops the probe loop
         * targeting the old till. The loaded POS page is
         * NEVER navigated away and no setup/login screen is
         * shown — the POS header flips to the disconnected
         * state by itself (it reads hasSavedConnection()).
         * The next app launch starts at first pairing (setup
         * screen: discovery + QR scan). POS data on the till
         * PC is untouched; no other app data is wiped. The
         * keep-alive service only holds locks (no targeting),
         * so it keeps serving the next pairing.
         */
        @JavascriptInterface
        fun removeConnection() {
            try {
                runOnUiThread {
                    try {
                        stopRetryLoop()
                        failCount = 0
                        // If a POS page is loaded, we are back
                        // to the loaded state (the page stays
                        // exactly as it is). If nothing ever
                        // loaded, stay in CONNECTING — the next
                        // launch starts at first pairing.
                        if (!lastUrl.isNullOrEmpty()) {
                            pageState = PageState.LOADED
                        }
                        prefs.edit()
                            .remove(KEY_TILL_HOST)
                            .remove(KEY_TILL_PORT)
                            .remove(KEY_TILL_ID)
                            .apply()
                        // Deliberately NO showSetup(), NO
                        // runConnectRound(), NO reload: the POS
                        // page stays exactly as it is (owner,
                        // Nov 29 — Remove must never bounce the
                        // user to a setup/login screen).
                    } catch (e: Exception) {
                        // Never let a bridge call crash the POS.
                    }
                }
            } catch (e: Exception) {
                // ignore
            }
        }

        /**
         * Owner, Nov 29 (connect state logic): does this
         * device hold a saved (permanent) till connection?
         * The POS header gates on it — CONNECTED (saved +
         * reachable) shows "● Connected" + Remove connection;
         * DISCONNECTED shows Connect only. After Remove
         * connection this reads false at once, so the header
         * flips to the disconnected state without any
         * navigation.
         */
        @JavascriptInterface
        fun hasSavedConnection(): Boolean {
            return try {
                !prefs.getString(KEY_TILL_HOST, "").isNullOrEmpty()
            } catch (e: Exception) {
                false
            }
        }

        /**
         * Owner, Dec 3 2026: the tab must remember the login —
         * staff never retype username + password. The POS login
         * page hands the last SUCCESSFUL sign-in here (one JSON
         * payload, POS lib/remember-login.ts); it is kept in
         * this app's private storage so it survives a till IP
         * change (new web origin), a WebView storage wipe and
         * app updates. It is only ever read back by the POS
         * login page to pre-fill its own form, and sent nowhere
         * except that form's login request to the till.
         */
        @JavascriptInterface
        fun saveLogin(json: String) {
            try {
                prefs.edit().putString(KEY_SAVED_LOGIN, json).apply()
            } catch (e: Exception) {
                // Never let a bridge call crash the POS.
            }
        }

        @JavascriptInterface
        fun getLogin(): String {
            return try {
                prefs.getString(KEY_SAVED_LOGIN, "") ?: ""
            } catch (e: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun clearLogin() {
            try {
                prefs.edit().remove(KEY_SAVED_LOGIN).apply()
            } catch (e: Exception) {
                // Never let a bridge call crash the POS.
            }
        }
    }

    companion object {
        private const val KEY_TILL_HOST = "till_host"
        private const val KEY_TILL_PORT = "till_port"
        // The till's stable identity (its install id, owner Nov 29):
        // discovery only follows replies carrying THIS id, so an IP
        // change heals to the same till — never a stranger's till.
        private const val KEY_TILL_ID = "till_id"
        private const val KEY_BATTERY_ASKED = "battery_exemption_asked"
        // The remembered sign-in payload (owner, Dec 3 2026) —
        // written/read only by the POS login page via the bridge.
        private const val KEY_SAVED_LOGIN = "saved_login"
        private const val DEFAULT_PORT = 3000
        // Watchdog cadence (owner, Dec 3 2026): probe the saved
        // till every 15 s while the POS page is loaded.
        private const val WATCHDOG_DELAY_MS = 15000L
        // Owner, Nov 28: "signal aty e foran 1 second m connect" —
        // probe every second (rounds never overlap: roundInFlight).
        private const val RETRY_DELAY_MS = 1000L
        private const val DISCOVERY_PORT = 47474
        private const val DISCOVERY_PROBE = "KKR-TILL-DISCOVER"
        private const val REPLY_PREFIX = "KKR-TILL-HERE:"
        private const val DISCOVERY_WINDOW_MS = 2400L
    }
}
