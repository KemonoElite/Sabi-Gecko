package io.github.kemonoelite.sabigecko

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.util.Log
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.WebExtension
import java.lang.ref.WeakReference
import java.util.Locale

/**
 * One GeckoView engine per app, with its two built-in extensions:
 *  - the bridge (assets/extensions/bridge), Sabi Gecko's own;
 *  - uBlock Origin (assets/extensions/ublock, downloaded by CI).
 *
 * Created from the activity, never from Application.onCreate: GeckoView
 * runs pages in extra processes that also create the Application.
 */
object Gecko {
    private const val TAG = "SabiGecko"
    const val UBLOCK_ID = "uBlock0@raymondhill.net"

    private var runtime: GeckoRuntime? = null

    /** The bridge extension, once installed (null if that failed). */
    var bridge: WebExtension? = null
        private set
    /** Why the bridge failed to install, if it did. */
    var bridgeError: String? = null
        private set

    /** uBlock Origin, once installed (null if it isn't in this build). */
    var ublock: WebExtension? = null
        private set

    /**
     * uBlock Origin's toolbar button. [WebExtension.Action.click] opens its
     * popup for the active tab (see [WebExtensionController.setTabActive]),
     * which GeckoView asks [PopupHost] to show.
     */
    var ublockAction: WebExtension.Action? = null
        private set

    /** Shows an extension's popup: MainActivity, while it's alive. */
    interface PopupHost {
        /**
         * An open session for GeckoView to load the popup into, or null to
         * show none. [toggle]: close the popup instead if it's already open.
         */
        fun showExtensionPopup(toggle: Boolean): GeckoSession?
    }

    private var popupHost: WeakReference<PopupHost>? = null

    fun setPopupHost(host: PopupHost?) {
        popupHost = host?.let { WeakReference(it) }
    }

    /** Where uBlock Origin's own pages live (moz-extension://<uuid>/). */
    fun isUblockPage(url: String?): Boolean {
        val base = ublock?.metaData?.baseUrl ?: return false
        return url != null && url.startsWith(base)
    }

    /**
     * A tab uBlock Origin asked for (its dashboard, logger, a filter list,
     * a support link). GeckoView has no tabs of its own: uBlock's pages open
     * in [UblockActivity], web pages in the browser.
     */
    fun openTab(context: Context, url: String?) {
        if (url.isNullOrEmpty()) return
        val intent = if (isUblockPage(url)) {
            Intent(context, UblockActivity::class.java).putExtra(UblockActivity.EXTRA_URL, url)
        } else if (url.startsWith("https://") || url.startsWith("http://")) {
            Intent(Intent.ACTION_VIEW, Uri.parse(url))
        } else {
            Log.w(TAG, "uBlock Origin asked for a tab we can't open: $url")
            return
        }
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }.onFailure { Log.w(TAG, "can't open $url", it) }
    }

    private fun connectUblock(context: Context, ext: WebExtension) {
        ext.setActionDelegate(object : WebExtension.ActionDelegate {
            // Called with session == null for the default button, as soon as
            // the delegate is set; per-tab overrides (the badge) aren't needed.
            override fun onBrowserAction(extension: WebExtension, session: GeckoSession?, action: WebExtension.Action) {
                if (session == null) ublockAction = action
            }

            override fun onTogglePopup(extension: WebExtension, action: WebExtension.Action): GeckoResult<GeckoSession>? =
                popupHost?.get()?.showExtensionPopup(toggle = true)?.let { GeckoResult.fromValue(it) }

            override fun onOpenPopup(extension: WebExtension, action: WebExtension.Action): GeckoResult<GeckoSession>? =
                popupHost?.get()?.showExtensionPopup(toggle = false)?.let { GeckoResult.fromValue(it) }
        })
        ext.setTabDelegate(object : WebExtension.TabDelegate {
            override fun onNewTab(source: WebExtension, createDetails: WebExtension.CreateTabDetails): GeckoResult<GeckoSession>? {
                val host = popupHost?.get() as? Context ?: context
                openTab(host, createDetails.url)
                // We opened it ourselves; GeckoView makes no tab.
                return null
            }
        })
    }

    // Pages must load only after both extensions are installed: an extension
    // installed later doesn't reach a page that's already open, and Facebook
    // is one long-lived page, so the bridge would never run.
    private var waiting = 2
    private val readyCallbacks = mutableListOf<() -> Unit>()

    /** Runs [fn] on the main thread once both extensions are installed (or failed). */
    fun whenReady(fn: () -> Unit) {
        if (waiting == 0) fn() else readyCallbacks += fn
    }

    private fun settled() {
        if (waiting == 0 || --waiting > 0) return
        val callbacks = readyCallbacks.toList()
        readyCallbacks.clear()
        callbacks.forEach { it() }
    }

    fun runtime(context: Context): GeckoRuntime {
        runtime?.let { return it }
        val app = context.applicationContext
        initCore(app)
        val settings = GeckoRuntimeSettings.Builder()
            .consoleOutput(BuildConfig.DEBUG)
            .aboutConfigEnabled(BuildConfig.DEBUG)
            .build()
        val rt = GeckoRuntime.create(app, settings)
        val controller = rt.webExtensionController
        // installBuiltIn (not ensureBuiltIn): always the bridge from this APK.
        controller.installBuiltIn("resource://android/assets/extensions/bridge/").accept(
            { ext ->
                bridge = ext
                Log.i(TAG, "bridge extension ready")
                settled()
            },
            { e ->
                bridgeError = e?.message ?: e?.toString() ?: "unknown error"
                Log.e(TAG, "bridge extension failed", e)
                settled()
            },
        )
        // ensureBuiltIn keeps uBlock Origin's settings and filter lists.
        controller.ensureBuiltIn("resource://android/assets/extensions/ublock/", UBLOCK_ID).accept(
            { ext ->
                ublock = ext
                ext?.let { connectUblock(app, it) }
                Log.i(TAG, "uBlock Origin ready: ${ext?.metaData?.version}")
                settled()
            },
            { e ->
                Log.e(TAG, "uBlock Origin failed", e)
                settled()
            },
        )
        runtime = rt
        return rt
    }

    private fun initCore(context: Context) {
        val config = context.resources.configuration
        val json = JSONObject()
            .put("config_dir", context.filesDir.absolutePath)
            .put("cache_dir", context.cacheDir.absolutePath)
            .put("identifier", context.packageName)
            .put("version", BuildConfig.VERSION_NAME)
            .put("locale", Locale.getDefault().toLanguageTag())
            .put("landscape", config.orientation == Configuration.ORIENTATION_LANDSCAPE)
            .put("smallest_width_dp", config.smallestScreenWidthDp)
        val error = Core.init(json.toString())
        if (error.isNotEmpty()) Log.e(TAG, "core: $error")
    }
}
