package io.github.kemonoelite.sabigecko

import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.NavigationDelegate.LoadRequest
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.ContentPermission
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.MediaSession
import org.mozilla.geckoview.WebExtension
import java.util.concurrent.Executors

/**
 * Facebook in GeckoView. Asks the Rust core what to do at every step and
 * runs the effects it returns (see Effects).
 */
class MainActivity : ComponentActivity(), Gecko.PopupHost {
    lateinit var session: GeckoSession
        private set

    private lateinit var container: FrameLayout
    private lateinit var geckoView: GeckoView
    private lateinit var effects: Effects
    private lateinit var prompts: Prompts
    private lateinit var ublockPopup: UblockPopup

    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    private var canGoBack = false
    private var fullScreen = false
    /** The bridge on the current page (null on pages without it). */
    private var port: WebExtension.Port? = null

    private var barColor = Color.BLACK
    private var lightBars = false
    private var immersive = false

    /** Turn with the phone (the setting, or a tablet); else stay upright. */
    private var rotateFree = true
    /** The full-screen video is wider than tall; null when not known. */
    private var videoWide: Boolean? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        effects = Effects(this)
        prompts = Prompts(this)

        // Edge to edge; the padding keeps the page clear of the status bar,
        // navigation bar and keyboard, and shows Facebook's theme colour.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        container = FrameLayout(this)
        geckoView = GeckoView(this)
        container.addView(geckoView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(container)
        ublockPopup = UblockPopup(this, container, prompts)
        ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            if (immersive || fullScreen) v.setPadding(0, 0, 0, ime.bottom)
            else v.setPadding(sys.left, sys.top, sys.right, maxOf(sys.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        val runtime = Gecko.runtime(this)
        val start = Core.run("startup")
        val desktop = start.optJSONObject("value")?.optBoolean("desktop") ?: false
        val userAgent = start.optJSONObject("value")?.optString("user_agent").orEmpty()
        session = GeckoSession(
            GeckoSessionSettings.Builder()
                .userAgentMode(if (desktop) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP else GeckoSessionSettings.USER_AGENT_MODE_MOBILE)
                .viewportMode(if (desktop) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP else GeckoSessionSettings.VIEWPORT_MODE_MOBILE)
                .apply { if (userAgent.isNotEmpty()) userAgentOverride(userAgent) }
                .build(),
        )
        session.navigationDelegate = navigation
        session.progressDelegate = progress
        session.contentDelegate = content
        session.permissionDelegate = permissions
        session.promptDelegate = prompts
        session.mediaSessionDelegate = media
        session.open(runtime)
        geckoView.setSession(session)
        Gecko.setPopupHost(this)

        effects.run(start)
        if (intent?.action == ACTION_SETTINGS) settingsWanted = true

        // Load only once the extensions are in, so the bridge reaches the page.
        val home = start.optJSONObject("value")?.optString("home") ?: "https://facebook.com/"
        val first = linkFrom(intent) ?: home
        var loaded = false
        var attached = false
        fun attachBridge() {
            val ext = Gecko.bridge ?: return
            if (attached) return
            attached = true
            session.webExtensionController.setMessageDelegate(ext, bridge, NATIVE_APP)
        }
        fun load() {
            if (loaded || isDestroyed) return
            loaded = true
            attachBridge()
            session.loadUri(first)
        }
        Gecko.whenReady {
            if (isDestroyed) return@whenReady
            if (Gecko.bridge == null) {
                effects.toast("Sabi Gecko: bridge extension failed: ${Gecko.bridgeError ?: "unknown error"}")
            }
            if (!loaded) {
                load()
            } else if (!attached && Gecko.bridge != null) {
                // Loaded early (see below); reload so the bridge reaches the page.
                attachBridge()
                session.reload()
            }
        }
        // Don't leave the screen blank if an install hangs.
        main.postDelayed({ load() }, 10_000)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        linkFrom(intent)?.let { session.loadUri(it) }
        if (intent.action == ACTION_SETTINGS) openSettings()
    }

    override fun onResume() {
        super.onResume()
        // This is the tab extensions see as current: uBlock Origin's popup,
        // element picker and per-site switch act on it.
        Gecko.runtime(this).webExtensionController.setTabActive(session, true)
    }

    override fun onDestroy() {
        ublockPopup.close()
        Gecko.setPopupHost(null)
        session.close()
        super.onDestroy()
    }

    /** A Facebook link Sabi Gecko was opened with. */
    private fun linkFrom(intent: Intent?): String? {
        val url = intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString ?: return null
        return url.takeIf { Core.run("classify", JSONObject().put("url", it)).optString("value") == "allow" }
    }

    // ---- What the core asks for -------------------------------------------

    fun setBars(color: Int, light: Boolean, immersive: Boolean) {
        barColor = color
        lightBars = light
        this.immersive = immersive
        applyBars()
    }

    private fun applyBars() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (immersive || fullScreen) {
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
            controller.isAppearanceLightStatusBars = lightBars
            controller.isAppearanceLightNavigationBars = lightBars
        }
        container.setBackgroundColor(if (fullScreen) Color.BLACK else barColor)
        ViewCompat.requestApplyInsets(container)
    }

    /**
     * Facebook's site reloads, back to the feed, when the screen turns. So
     * unless [free], the app stays upright and only a full-screen video
     * turns: to landscape when it's wide, even with auto-rotate off (as
     * video apps do); not at all when it's tall (reels); as the phone's own
     * auto-rotate setting allows when its size isn't known.
     */
    fun setRotation(free: Boolean) {
        rotateFree = free
        applyOrientation()
    }

    private fun applyOrientation() {
        val wanted = when {
            rotateFree -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            !fullScreen -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            videoWide == true -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            videoWide == false -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else -> ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        }
        if (requestedOrientation != wanted) requestedOrientation = wanted
    }

    fun setDesktop(desktop: Boolean, userAgent: String) {
        session.settings.setUserAgentOverride(userAgent.ifEmpty { null })
        session.settings.userAgentMode =
            if (desktop) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP else GeckoSessionSettings.USER_AGENT_MODE_MOBILE
        session.settings.viewportMode =
            if (desktop) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP else GeckoSessionSettings.VIEWPORT_MODE_MOBILE
    }

    // ---- Settings from the launcher shortcut --------------------------------

    private var pageUrl = ""
    private var warnedNoBridge = false

    /** Set when the settings shortcut arrives before the page is ready. */
    private var settingsWanted = false

    /**
     * Opens Sabi's settings without Facebook's page: the launcher shortcut
     * ("Sabi settings") works even if Facebook moves the gear button's spot.
     */
    private fun openSettings() {
        val p = port
        if (p == null) {
            settingsWanted = true
            return
        }
        settingsWanted = false
        val reply = Core.run("settings_open")
        effects.run(reply)
        val html = reply.optString("value")
        if (html.isEmpty()) return
        p.postMessage(
            JSONObject().put("event", "back").put("action", JSONObject().put("do", "render").put("html", html)),
        )
    }

    // ---- uBlock Origin's popup ---------------------------------------------

    /** As if its toolbar button were tapped; GeckoView then calls [showExtensionPopup]. */
    fun openUblockPopup() {
        val action = Gecko.ublockAction
        if (Gecko.ublock == null || action == null) {
            effects.toast(Core.text("ublock_unavailable"))
            return
        }
        Gecko.runtime(this).webExtensionController.setTabActive(session, true)
        action.click()
    }

    override fun showExtensionPopup(toggle: Boolean): GeckoSession? {
        if (isDestroyed) return null
        if (toggle && ublockPopup.isOpen) {
            ublockPopup.close()
            return null
        }
        return ublockPopup.open(Gecko.runtime(this))
    }

    // ---- Back button --------------------------------------------------------

    private fun back() {
        if (ublockPopup.close()) return
        if (fullScreen) {
            session.exitFullScreen()
            return
        }
        val reply = Core.run("back_pressed")
        effects.run(reply)
        val action = reply.optJSONObject("value") ?: return
        if (action.optString("do") == "nothing") return
        val p = port
        if (p == null) {
            // No bridge on this page (an error page, say): plain back.
            if (canGoBack) session.goBack() else finish()
            return
        }
        p.postMessage(JSONObject().put("event", "back").put("action", action))
    }

    // ---- The bridge extension ----------------------------------------------

    private val bridge = object : WebExtension.MessageDelegate {
        // One-off messages (runtime.sendNativeMessage). The bridge uses the
        // port below; this stays for anything that still sends this way.
        override fun onMessage(nativeApp: String, message: Any, sender: WebExtension.MessageSender): GeckoResult<Any>? {
            val msg = message as? JSONObject ?: return null
            val result = GeckoResult<Any>()
            handle(msg) { reply -> result.complete(reply) }
            return result
        }

        override fun onConnect(p: WebExtension.Port) {
            port = p
            if (settingsWanted) main.post { openSettings() }
            p.setDelegate(object : WebExtension.PortDelegate {
                override fun onPortMessage(message: Any, port: WebExtension.Port) {
                    val msg = message as? JSONObject ?: return
                    val id = msg.opt("id")
                    handle(msg) { reply ->
                        if (id != null) port.postMessage(JSONObject().put("id", id).put("reply", reply))
                    }
                }

                override fun onDisconnect(port: WebExtension.Port) {
                    if (this@MainActivity.port === port) this@MainActivity.port = null
                }
            })
        }
    }

    /** Runs one bridge request through the core; [done] gets the reply on the main thread. */
    private fun handle(msg: JSONObject, done: (JSONObject) -> Unit) {
        val cmd = msg.optString("cmd")
        val args = msg.optJSONObject("args") ?: JSONObject()
        if (cmd == "log") {
            // Problems in the page side; shown while Sabi Gecko is new.
            val text = "${args.optString("where")}: ${args.optString("message")}"
            Log.w(TAG, "bridge: $text")
            effects.toast("Sabi Gecko: $text")
            done(JSONObject())
            return
        }
        if (cmd == "back_page_result") args.put("can_go_back", canGoBack)
        // Off the UI thread: decoding a downloaded video takes a while.
        worker.execute {
            val reply = Core.run(cmd, args)
            main.post {
                effects.run(reply)
                done(reply)
            }
        }
    }

    // ---- GeckoView delegates -----------------------------------------------

    private val navigation = object : GeckoSession.NavigationDelegate {
        override fun onLoadRequest(session: GeckoSession, request: LoadRequest): GeckoResult<AllowOrDeny> {
            val reply = Core.run("classify", JSONObject().put("url", request.uri))
            effects.run(reply)
            return GeckoResult.fromValue(if (reply.optString("value") == "allow") AllowOrDeny.ALLOW else AllowOrDeny.DENY)
        }

        override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
            this@MainActivity.canGoBack = canGoBack
        }
    }

    private val progress = object : GeckoSession.ProgressDelegate {
        override fun onPageStart(session: GeckoSession, url: String) {
            pageUrl = url
            effects.run(Core.run("page_started"))
        }

        override fun onPageStop(session: GeckoSession, success: Boolean) {
            // The bridge connects as soon as a Facebook page starts; if it
            // hasn't by the time the page finishes, settings and downloads
            // can't work. Say so once, so it's not a silent failure.
            val facebook = Regex("^https://([a-z0-9-]+\\.)?(facebook|messenger)\\.com/").containsMatchIn(pageUrl)
            if (success && facebook && port == null && !warnedNoBridge) {
                warnedNoBridge = true
                effects.toast("Sabi Gecko: the page bridge isn't running, so settings and downloads won't work")
            }
        }
    }

    private val content = object : GeckoSession.ContentDelegate {
        override fun onFullScreen(session: GeckoSession, fullScreen: Boolean) {
            this@MainActivity.fullScreen = fullScreen
            if (!fullScreen) videoWide = null
            applyBars()
            applyOrientation()
        }

        override fun onCrash(session: GeckoSession) = recreate()

        override fun onKill(session: GeckoSession) = recreate()
    }

    // The size of a video that goes full screen, so a wide one can turn the
    // screen sideways (see setRotation).
    private val media = object : MediaSession.Delegate {
        override fun onFullscreen(
            session: GeckoSession,
            mediaSession: MediaSession,
            enabled: Boolean,
            meta: MediaSession.ElementMetadata?,
        ) {
            videoWide = if (enabled && meta != null && meta.width > 0 && meta.height > 0) meta.width > meta.height else null
            applyOrientation()
        }
    }

    private val permissions = object : GeckoSession.PermissionDelegate {
        // Let videos play with sound; refuse everything else Facebook asks
        // for (notifications, location, …).
        override fun onContentPermissionRequest(session: GeckoSession, perm: ContentPermission): GeckoResult<Int> {
            val allow = perm.permission == GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE ||
                perm.permission == GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE
            return GeckoResult.fromValue(if (allow) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY)
        }
    }

    companion object {
        private const val TAG = "SabiGecko"
        /** Must match browser.runtime.sendNativeMessage("sabi", …) in the bridge. */
        const val NATIVE_APP = "sabi"
        const val ACTION_SETTINGS = "io.github.kemonoelite.sabigecko.SETTINGS"
    }
}
