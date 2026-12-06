package io.github.kemonoelite.sabigecko

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import org.mozilla.geckoview.GeckoRuntimeSettings
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

/**
 * Carries out the effects in a core reply (see `Effect` in core/src/app.rs).
 * Nothing here decides anything; it only does what Android alone can do.
 */
class Effects(private val activity: MainActivity) {
    private val io = Executors.newSingleThreadExecutor()

    fun run(reply: JSONObject) {
        reply.optString("error").takeIf { it.isNotEmpty() }?.let { Log.w(TAG, "core: $it") }
        val list = reply.optJSONArray("effects") ?: return
        for (i in 0 until list.length()) {
            val e = list.optJSONObject(i) ?: continue
            try {
                apply(e)
            } catch (t: Throwable) {
                Log.e(TAG, "effect ${e.optString("type")} failed", t)
            }
        }
    }

    private fun apply(e: JSONObject) {
        when (e.optString("type")) {
            "system_bars" -> activity.setBars(e.getInt("color"), e.getBoolean("light"), e.getBoolean("immersive"))
            "user_agent" -> activity.setDesktop(e.getBoolean("desktop"), e.optString("ua"))
            "orientation" -> activity.setRotation(e.getBoolean("free"))
            // AMOLED Black needs Facebook's dark theme: ask pages for dark.
            "color_scheme" -> Gecko.runtime(activity).settings.setPreferredColorScheme(
                if (e.optBoolean("dark")) GeckoRuntimeSettings.COLOR_SCHEME_DARK else GeckoRuntimeSettings.COLOR_SCHEME_SYSTEM,
            )
            "reload" -> activity.session.reload()
            "go_back" -> activity.session.goBack()
            "exit" -> activity.finishAffinity()
            "open_external" -> openExternal(e.getString("url"))
            "open_ublock" -> activity.startActivity(Intent(activity, UblockActivity::class.java))
            "open_ublock_popup" -> activity.openUblockPopup()
            "toast" -> toast(e.getString("text"))
            "save_download" -> io.execute {
                val ok = saveToDownloads(File(e.getString("path")), e.getString("mime"), e.getString("name"))
                activity.runOnUiThread { toast(if (ok) e.getString("ok") else e.getString("failed")) }
            }
            "copy_image" -> {
                val ok = copyImage(File(e.getString("path")))
                toast(if (ok) e.getString("ok") else e.getString("failed"))
            }
            else -> Log.w(TAG, "unknown effect: $e")
        }
    }

    fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()

    private fun openExternal(url: String) {
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: ActivityNotFoundException) {
            toast(Core.text("not_supported"))
        }
    }

    /** Copies `src` into the shared Downloads folder, then deletes it. */
    private fun saveToDownloads(src: File, mime: String, name: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = activity.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IOException("MediaStore refused the file")
                try {
                    val out = resolver.openOutputStream(uri) ?: throw IOException("no output stream")
                    out.use { o -> src.inputStream().use { it.copyTo(o) } }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                } catch (e: Exception) {
                    resolver.delete(uri, null, null)
                    throw e
                }
            } else {
                @Suppress("DEPRECATION")
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                dir.mkdirs()
                src.copyTo(uniqueFile(dir, name))
            }
            true
        } catch (e: Exception) {
            Log.e(TAG, "save failed", e)
            false
        } finally {
            src.delete()
        }
    }

    /** `dir/name`, or `name (1).ext` etc. if taken. MediaStore does this itself. */
    private fun uniqueFile(dir: File, name: String): File {
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var file = File(dir, name)
        var n = 1
        while (file.exists()) file = File(dir, "$stem (${n++})$ext")
        return file
    }

    private fun copyImage(file: File): Boolean = try {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newUri(activity.contentResolver, "Image", uri))
        true
    } catch (e: Exception) {
        Log.e(TAG, "copy failed", e)
        false
    }

    companion object {
        private const val TAG = "SabiGecko"
    }
}
