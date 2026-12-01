package io.github.kemonoelite.sabigecko

import android.content.Context
import android.content.res.Configuration
import android.util.Log
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.WebExtension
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

    /** Resolves to the bridge extension once it's installed. */
    lateinit var bridge: GeckoResult<WebExtension>
        private set

    /** uBlock Origin, once installed (null if it isn't in this build). */
    var ublock: WebExtension? = null
        private set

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
        bridge = controller.installBuiltIn("resource://android/assets/extensions/bridge/")
        bridge.accept({ Log.i(TAG, "bridge extension ready") }, { e -> Log.e(TAG, "bridge extension failed", e) })
        // ensureBuiltIn keeps uBlock Origin's settings and filter lists.
        controller.ensureBuiltIn("resource://android/assets/extensions/ublock/", UBLOCK_ID).accept(
            { ext -> ublock = ext; Log.i(TAG, "uBlock Origin ready: ${ext?.metaData?.version}") },
            { e -> Log.e(TAG, "uBlock Origin failed", e) },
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
