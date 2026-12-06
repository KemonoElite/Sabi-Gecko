package io.github.kemonoelite.sabigecko

import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.NavigationDelegate.LoadRequest
import org.mozilla.geckoview.GeckoView

/**
 * uBlock Origin's popup (what its toolbar button opens in Firefox), as a
 * sheet over Facebook's page: the big switch that turns it off for the site,
 * the element picker and zapper, per-site switches and the blocked count.
 *
 * GeckoView loads the popup into the session [open] returns. uBlock closes
 * the popup itself (window.close) when the element picker starts, so the
 * picker shows on Facebook's page underneath.
 */
class UblockPopup(
    private val activity: MainActivity,
    /** Where the sheet goes: MainActivity's container, over the page. */
    private val host: FrameLayout,
    private val prompts: Prompts,
) {
    private var session: GeckoSession? = null
    private var root: View? = null

    val isOpen: Boolean get() = root != null

    /** Opens an empty sheet; returns its session for GeckoView to load the popup into. */
    fun open(runtime: GeckoRuntime): GeckoSession {
        close()
        val dp = activity.resources.displayMetrics.density
        val dark = (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        val surface = if (dark) 0xFF1C1B1F.toInt() else Color.WHITE

        val s = GeckoSession()
        s.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onCloseRequest(session: GeckoSession) {
                if (session === this@UblockPopup.session) close()
            }

            override fun onCrash(session: GeckoSession) {
                close()
            }

            override fun onKill(session: GeckoSession) {
                close()
            }
        }
        s.navigationDelegate = object : GeckoSession.NavigationDelegate {
            // The popup is uBlock's own page; anything else it links to opens
            // where it belongs (uBlock's pages in UblockActivity, the web in
            // the browser), not inside the sheet.
            override fun onLoadRequest(session: GeckoSession, request: LoadRequest): GeckoResult<AllowOrDeny> {
                val uri = request.uri
                if (uri.startsWith("moz-extension:") || uri.startsWith("about:")) return GeckoResult.fromValue(AllowOrDeny.ALLOW)
                Gecko.openTab(activity, uri)
                return GeckoResult.fromValue(AllowOrDeny.DENY)
            }

            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                Gecko.openTab(activity, uri)
                return null
            }
        }
        s.promptDelegate = prompts
        s.open(runtime)

        // Drawn as a TextureView so it can sit on top of the page's own GeckoView.
        val view = GeckoView(activity)
        view.setViewBackend(GeckoView.BACKEND_TEXTURE_VIEW)
        view.coverUntilFirstPaint(surface)
        view.setSession(s)

        val handle = View(activity).apply {
            background = GradientDrawable().apply {
                cornerRadius = 2 * dp
                setColor(if (dark) 0x66FFFFFF else 0x33000000)
            }
        }
        val sheet = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                val r = 20 * dp
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
                setColor(surface)
            }
            clipToOutline = true
            isClickable = true // taps on the sheet don't reach the scrim
            addView(
                handle,
                LinearLayout.LayoutParams((32 * dp).toInt(), (4 * dp).toInt()).apply {
                    gravity = Gravity.CENTER_HORIZONTAL
                    topMargin = (10 * dp).toInt()
                    bottomMargin = (6 * dp).toInt()
                },
            )
            addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        // Leave the top of Facebook's page in sight, like a bottom sheet.
        val sheetTop = maxOf((host.height * 0.15f).toInt(), (48 * dp).toInt())
        val scrim = FrameLayout(activity).apply {
            setBackgroundColor(0x99000000.toInt())
            isClickable = true
            setOnClickListener { close() }
            addView(
                sheet,
                FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.BOTTOM).apply {
                    topMargin = sheetTop
                },
            )
        }
        host.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        session = s
        root = scrim
        return s
    }

    /** Closes the sheet; false if it wasn't open. */
    fun close(): Boolean {
        val r = root ?: return false
        root = null
        val s = session
        session = null
        host.removeView(r)
        s?.close()
        return true
    }
}
