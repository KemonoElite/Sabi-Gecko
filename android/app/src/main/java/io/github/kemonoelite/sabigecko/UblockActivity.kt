package io.github.kemonoelite.sabigecko

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.NavigationDelegate.LoadRequest
import org.mozilla.geckoview.GeckoView

/**
 * uBlock Origin's own pages: its dashboard (from Sabi's settings), and any
 * page it opens as a tab (logger, filter list viewer, …), given as [EXTRA_URL].
 */
class UblockActivity : ComponentActivity() {
    private lateinit var session: GeckoSession
    private var canGoBack = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val runtime = Gecko.runtime(this)
        val asked = intent?.getStringExtra(EXTRA_URL)?.takeIf { Gecko.isUblockPage(it) }
        val page = asked ?: Gecko.ublock?.metaData?.optionsPageUrl
        if (page == null) {
            Toast.makeText(this, Core.text("ublock_unavailable"), Toast.LENGTH_LONG).show()
            finish()
            return
        }
        session = GeckoSession()
        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            // uBlock's own pages load here; web links open in the browser.
            override fun onLoadRequest(session: GeckoSession, request: LoadRequest): GeckoResult<AllowOrDeny> {
                val uri = request.uri
                if (uri.startsWith("moz-extension:") || uri.startsWith("about:")) return GeckoResult.fromValue(AllowOrDeny.ALLOW)
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri))) }
                return GeckoResult.fromValue(AllowOrDeny.DENY)
            }

            // Links that open a new window (target="_blank", window.open).
            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                Gecko.openTab(this@UblockActivity, uri)
                return null
            }

            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
                this@UblockActivity.canGoBack = canGoBack
            }
        }
        session.contentDelegate = object : GeckoSession.ContentDelegate {
            // uBlock's pages close themselves with window.close().
            override fun onCloseRequest(session: GeckoSession) = finish()
        }
        session.promptDelegate = Prompts(this)
        session.open(runtime)
        val view = GeckoView(this)
        view.setSession(session)
        // Keep clear of the status/navigation bars and keyboard (Android 15
        // always draws apps edge to edge).
        val container = FrameLayout(this)
        container.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(sys.left, sys.top, sys.right, sys.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(container)
        session.loadUri(page)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (canGoBack) session.goBack() else finish()
            }
        })
    }

    override fun onDestroy() {
        if (::session.isInitialized) session.close()
        super.onDestroy()
    }

    companion object {
        /** A uBlock Origin page to open instead of the dashboard. */
        const val EXTRA_URL = "io.github.kemonoelite.sabigecko.UBLOCK_URL"
    }
}
