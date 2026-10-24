package app.mali.finance.widget

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** A call's outcome: the answer's `data`, or why there is none. */
sealed class Result<out T> {
    data class Ok<T>(val value: T) : Result<T>()
    data class Err(val failure: Failure) : Result<Nothing>()
}

data class Saved(val created: Boolean, val message: String, val walletBalanceText: String, val summaryJson: JSONObject)

/**
 * The quick-entry API, with the device token (Authorization: Bearer). Nothing is retried that
 * could double an entry: a save is retried only on a lost connection, always with the same
 * requestId, which the server turns into "already saved" instead of a second record.
 */
class QuickEntryApi(private val store: WidgetStore) {

    suspend fun context(): Result<QuickContext> = withContext(Dispatchers.IO) {
        when (val r = call("GET", "/api/quick-entry", null)) {
            is Result.Ok -> {
                store.cachedContext = r.value.toString()
                val ctx = parseContext(r.value)
                store.language = ctx.language
                store.cachedSummary = r.value.getJSONObject("summary").toString()
                Result.Ok(ctx)
            }
            is Result.Err -> r
        }
    }

    suspend fun save(entry: Entry): Result<Saved> = withContext(Dispatchers.IO) {
        var last: Result<JSONObject> = Result.Err(Failure.Network)
        for (attempt in 0..RETRIES) {
            if (attempt > 0) delay(800L * attempt)
            last = call("POST", "/api/quick-entry", entryJson(entry))
            if (last !is Result.Err || last.failure != Failure.Network) break
        }
        when (val r = last) {
            is Result.Ok -> {
                val summary = r.value.getJSONObject("summary")
                store.cachedSummary = summary.toString()
                Result.Ok(Saved(r.value.getBoolean("created"), r.value.getString("message"), r.value.getString("walletBalanceText"), summary))
            }
            is Result.Err -> r
        }
    }

    /** The widget signs itself out (best effort: without a connection, the token simply ends on its own later). */
    suspend fun unlinkOnServer() = withContext(Dispatchers.IO) { call("DELETE", "/api/quick-entry/device", null) }

    private fun call(method: String, path: String, body: JSONObject?): Result<JSONObject> {
        val base = store.baseUrl
        val token = store.token()
        if (base == null || token == null) return Result.Err(Failure.Unauthorized)
        val conn = try {
            URL(base + path).openConnection() as HttpURLConnection
        } catch (_: IOException) {
            return Result.Err(Failure.Network)
        }
        return try {
            conn.requestMethod = method
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Accept", "application/json")
            conn.setRequestProperty("Accept-Language", store.language)
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val text = (if (status in 200..299) conn.inputStream else conn.errorStream)?.use { it.readBytes().toString(Charsets.UTF_8) }
            if (status == 204) return Result.Ok(JSONObject())
            if (status in 200..299 && text != null) Result.Ok(JSONObject(text).getJSONObject("data")) else Result.Err(classify(status, text))
        } catch (_: IOException) {
            Result.Err(Failure.Network)
        } catch (_: org.json.JSONException) {
            Result.Err(Failure.Server)
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        private const val RETRIES = 2
    }
}
