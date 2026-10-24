package app.mali.finance.widget

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The widget's link to the account, in the app's private storage.
 *
 * The device token is encrypted with an AES-256-GCM key that lives in the Android Keystore (it
 * never leaves the secure hardware / keystore daemon and isn't backed up), so the stored value is
 * useless anywhere else. The preferences file is also excluded from backups (data_extraction_rules).
 * The cached context (wallet and category names, today's figures) lets the form open instantly and
 * the widget draw without a request; it is refreshed on every successful call.
 */
class WidgetStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    val baseUrl: String? get() = prefs.getString(KEY_BASE_URL, null)
    val deviceId: Long? get() = prefs.getLong(KEY_DEVICE_ID, -1).takeIf { it > 0 }
    val linked: Boolean get() = baseUrl != null && prefs.contains(KEY_TOKEN)

    /** Amounts on the home screen are hidden when the app's privacy mode is on. */
    var amountsHidden: Boolean
        get() = prefs.getBoolean(KEY_HIDDEN, false)
        set(value) = prefs.edit().putBoolean(KEY_HIDDEN, value).apply()

    fun link(token: String, baseUrl: String, deviceId: Long) {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit()
            .clear()
            .putString(KEY_BASE_URL, baseUrl.trimEnd('/'))
            .putLong(KEY_DEVICE_ID, deviceId)
            .putString(KEY_TOKEN, b64(sealed))
            .putString(KEY_IV, b64(cipher.iv))
            .putBoolean(KEY_HIDDEN, amountsHidden)
            .commit()
    }

    /** The token, or null (not linked, or it can't be decrypted — e.g. restored onto another phone). */
    fun token(): String? {
        val sealed = prefs.getString(KEY_TOKEN, null) ?: return null
        val iv = prefs.getString(KEY_IV, null) ?: return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, unb64(iv))) }
            String(cipher.doFinal(unb64(sealed)), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    /** Forget the link and everything cached (the server-side token is revoked by the caller when it can be). */
    fun unlink() {
        val hidden = amountsHidden
        prefs.edit().clear().putBoolean(KEY_HIDDEN, hidden).commit()
    }

    var cachedContext: String?
        get() = prefs.getString(KEY_CONTEXT, null)
        set(value) = prefs.edit().putString(KEY_CONTEXT, value).putLong(KEY_CONTEXT_AT, System.currentTimeMillis()).apply()
    val cachedAt: Long get() = prefs.getLong(KEY_CONTEXT_AT, 0)

    /** Last summary after a save (drawn by the widget until the next context load). */
    var cachedSummary: String?
        get() = prefs.getString(KEY_SUMMARY, null)
        set(value) = prefs.edit().putString(KEY_SUMMARY, value).apply()

    /** The form starts from the wallet and category used last (ids only). */
    var lastWalletId: Long
        get() = prefs.getLong(KEY_LAST_WALLET, -1)
        set(value) = prefs.edit().putLong(KEY_LAST_WALLET, value).apply()
    fun lastRefId(kind: EntryKind): Long = prefs.getLong(KEY_LAST_REF + kind.wire, -1)
    fun setLastRefId(kind: EntryKind, id: Long) = prefs.edit().putLong(KEY_LAST_REF + kind.wire, id).apply()

    /** The language the widget last saw for the account ("ar" / "en"). */
    var language: String
        get() = prefs.getString(KEY_LANGUAGE, null) ?: if (java.util.Locale.getDefault().language == "en") "en" else "ar"
        set(value) = prefs.edit().putString(KEY_LANGUAGE, value).apply()

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun unb64(text: String) = Base64.decode(text, Base64.NO_WRAP)

    companion object {
        const val PREFS = "pfm_widget"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "pfm_widget_token"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_BASE_URL = "base_url"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_TOKEN = "token"
        private const val KEY_IV = "token_iv"
        private const val KEY_HIDDEN = "amounts_hidden"
        private const val KEY_CONTEXT = "context"
        private const val KEY_CONTEXT_AT = "context_at"
        private const val KEY_SUMMARY = "summary"
        private const val KEY_LANGUAGE = "language"
        private const val KEY_LAST_WALLET = "last_wallet"
        private const val KEY_LAST_REF = "last_ref_"
    }
}
