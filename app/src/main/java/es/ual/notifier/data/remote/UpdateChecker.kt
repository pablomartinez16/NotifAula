package es.ual.notifier.data.remote

import android.content.Context
import com.google.gson.JsonParser
import es.ual.notifier.BuildConfig
import es.ual.notifier.util.Constants
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

data class UpdateInfo(
    val versionTag: String,
    val downloadUrl: String,
    val notes: String
)

/**
 * Comprueba de forma anónima si existe una versión más reciente en GitHub Releases.
 * No envía ningún dato del usuario ni cookies; solo consulta el endpoint público de releases.
 */
object UpdateChecker {

    private val http: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()
    }

    suspend fun checkForUpdate(context: Context, force: Boolean = false): UpdateInfo? =
        withContext(Dispatchers.IO) {
            val prefs = context.applicationContext
                .getSharedPreferences(Constants.PREFS_NAME, Context.MODE_PRIVATE)
            val dismissedTag = prefs.getString(Constants.PREF_DISMISSED_UPDATE_TAG, null)
            val lastCheck = prefs.getLong(Constants.PREF_LAST_UPDATE_CHECK, 0L)
            val now = System.currentTimeMillis()

            // Si no es forzado y ya comprobamos recientemente, devolver la caché si sigue siendo nueva
            if (!force && (now - lastCheck) < Constants.UPDATE_CHECK_INTERVAL_MS) {
                val cachedTag = prefs.getString(Constants.PREF_CACHED_UPDATE_TAG, null)
                val cachedUrl = prefs.getString(Constants.PREF_CACHED_UPDATE_URL, null)
                val cachedNotes = prefs.getString(Constants.PREF_CACHED_UPDATE_NOTES, "").orEmpty()
                if (!cachedTag.isNullOrBlank() &&
                    !cachedUrl.isNullOrBlank() &&
                    isTrustedReleaseUrl(cachedUrl) &&
                    cachedTag != dismissedTag &&
                    isNewerVersion(cachedTag, BuildConfig.VERSION_NAME)
                ) {
                    return@withContext UpdateInfo(cachedTag, cachedUrl, cachedNotes)
                }
                return@withContext null
            }

            try {
                val req = Request.Builder()
                    .url(Constants.GITHUB_LATEST_RELEASE_API)
                    .header("Accept", "application/vnd.github+json")
                    .header("User-Agent", "NotifAula/${BuildConfig.VERSION_NAME}")
                    .get()
                    .build()

                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@withContext null
                    val bodyStr = resp.body?.string().orEmpty()
                    if (bodyStr.isBlank()) return@withContext null

                    val json = JsonParser.parseString(bodyStr).asJsonObject
                    val tag = json.str("tag_name") ?: return@withContext null
                    val htmlUrl = json.str("html_url") ?: Constants.GITHUB_RELEASES_PAGE
                    val rawNotes = json.str("body").orEmpty()

                    // Buscar enlace directo al APK en los assets de la release
                    var apkUrl: String? = null
                    val assets = json.getAsJsonArray("assets")
                    if (assets != null) {
                        for (el in assets) {
                            if (!el.isJsonObject) continue
                            val asset = el.asJsonObject
                            val name = asset.str("name").orEmpty()
                            if (name.endsWith(".apk", ignoreCase = true)) {
                                apkUrl = asset.str("browser_download_url")
                                break
                            }
                        }
                    }

                    val safeHtmlUrl = htmlUrl.takeIf { isTrustedReleaseUrl(it) }
                        ?: Constants.GITHUB_RELEASES_PAGE
                    val safeApkUrl = apkUrl?.takeIf { isTrustedReleaseUrl(it) }
                    val downloadUrl = safeApkUrl ?: safeHtmlUrl
                    val cleanNotes = cleanReleaseNotes(rawNotes)

                    prefs.edit()
                        .putLong(Constants.PREF_LAST_UPDATE_CHECK, now)
                        .putString(Constants.PREF_CACHED_UPDATE_TAG, tag)
                        .putString(Constants.PREF_CACHED_UPDATE_URL, downloadUrl)
                        .putString(Constants.PREF_CACHED_UPDATE_NOTES, cleanNotes)
                        .apply()

                    if (!isNewerVersion(tag, BuildConfig.VERSION_NAME)) {
                        return@withContext null
                    }
                    if (!force && tag == dismissedTag) {
                        return@withContext null
                    }
                    UpdateInfo(tag, downloadUrl, cleanNotes)
                }
            } catch (_: Exception) {
                null
            }
        }

    fun dismissVersion(context: Context, tag: String) {
        context.applicationContext
            .getSharedPreferences(Constants.PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(Constants.PREF_DISMISSED_UPDATE_TAG, tag)
            .apply()
    }

    /** Compara dos versiones tipo "v1.1.0" y "1.0" de forma numérica por segmentos. */
    fun isNewerVersion(remote: String, current: String): Boolean {
        val rParts = parseVersionParts(remote)
        val cParts = parseVersionParts(current)
        if (rParts.isEmpty()) return false
        val maxLen = maxOf(rParts.size, cParts.size)
        for (i in 0 until maxLen) {
            val r = rParts.getOrElse(i) { 0 }
            val c = cParts.getOrElse(i) { 0 }
            if (r > c) return true
            if (r < c) return false
        }
        return false
    }

    private fun isTrustedReleaseUrl(url: String): Boolean =
        url.startsWith("https://github.com/pablomartinez16/NotifAula/", ignoreCase = true)

    private fun parseVersionParts(raw: String): List<Int> {
        val clean = raw.trim().removePrefix("v").removePrefix("V").substringBefore("-")
        return clean.split(".").mapNotNull { it.toIntOrNull() }
    }

    private fun cleanReleaseNotes(markdown: String): String {
        if (markdown.isBlank()) return ""
        return markdown.lines()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("---") && !it.startsWith("### 📲") }
            .take(5)
            .joinToString("\n") { line ->
                line.replace(Regex("^#+\\s*"), "")
                    .replace("**", "")
                    .replace("`", "")
            }
            .take(260)
    }
}
