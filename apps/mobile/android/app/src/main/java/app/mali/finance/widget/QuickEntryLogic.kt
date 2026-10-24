package app.mali.finance.widget

import org.json.JSONArray
import org.json.JSONObject

/*
 * The quick-entry form's rules that don't need Android: reading what the user typed, what the
 * server's answers mean, and the request body. Every financial rule (wallet, category, fee,
 * balances, budgets) stays on the server — this only prepares the request and explains the answer.
 */

/**
 * The amount as the API expects it ("150" / "150.5"), or null when it isn't a positive amount with
 * at most two decimals. Accepts Arabic-Indic and Persian digits, the Arabic decimal separator and a
 * decimal comma; ignores spaces and thousands separators.
 */
fun normalizeAmount(input: String): String? {
    val sb = StringBuilder()
    for (ch in input.trim()) {
        when (ch) {
            in '0'..'9' -> sb.append(ch)
            in '٠'..'٩' -> sb.append('0' + (ch - '٠'))
            in '۰'..'۹' -> sb.append('0' + (ch - '۰'))
            '.', '٫', ',' -> sb.append('.')
            ' ', ' ', '٬', ' ', ' ' -> Unit
            else -> return null
        }
    }
    val text = sb.toString()
    if (!Regex("^\\d{1,12}(\\.\\d{1,2})?$").matches(text)) return null
    if (text.all { it == '0' || it == '.' }) return null
    return text.trimStart('0').let { if (it.isEmpty() || it.startsWith('.')) "0$it" else it }
}

enum class EntryKind(val wire: String) { EXPENSE("expense"), INCOME("income") }

data class Entry(
    val kind: EntryKind,
    val amount: String,
    val walletId: Long,
    /** Category (expense) or income source (income). */
    val refId: Long,
    val date: String?,
    val notes: String?,
    val applyFee: Boolean,
    /** One per entry the user is making; every retry of it sends the same one. */
    val requestId: String,
)

fun entryJson(e: Entry): JSONObject = JSONObject().apply {
    put("kind", e.kind.wire)
    put("amount", e.amount)
    put("walletId", e.walletId)
    if (e.kind == EntryKind.EXPENSE) {
        put("categoryId", e.refId)
        put("applyFee", e.applyFee)
    } else {
        put("incomeSourceId", e.refId)
    }
    if (e.date != null) put("date", e.date)
    if (!e.notes.isNullOrBlank()) put("notes", e.notes.trim())
    put("requestId", e.requestId)
}

/** Why a request didn't succeed — each one tells the user plainly that nothing new was saved (or may need a retry). */
sealed class Failure {
    /** No answer: the request may or may not have reached the server. Retrying with the same requestId is safe. */
    object Network : Failure()
    /** The link was revoked / expired: the user must link the widget again from the app. */
    object Unauthorized : Failure()
    object RateLimited : Failure()
    object Server : Failure()
    /** The server refused the entry (validation / a financial rule): its own message, in the account's language. */
    data class Rejected(val message: String) : Failure()
}

/**
 * The meaning of a non-2xx answer. A 5xx carrying the API's own error body means the API answered
 * and rolled the request back (nothing saved); any other 5xx (a proxy / gateway page) means no
 * answer from the API — the entry may or may not be saved, so it's retried with the same requestId.
 */
fun classify(status: Int, body: String?): Failure {
    val error = try {
        body?.let { JSONObject(it).optJSONObject("error") }
    } catch (_: Exception) {
        null
    }
    val message = error?.let { e -> firstFieldMessage(e) ?: e.optString("message").ifBlank { null } }
    return when {
        // Only 401 means the link itself is gone (a 403 is a refused request, e.g. a misconfigured server address).
        status == 401 -> Failure.Unauthorized
        status == 429 -> Failure.RateLimited
        status >= 500 -> if (error != null) Failure.Server else Failure.Network
        status in 400..499 && message != null -> Failure.Rejected(message)
        else -> Failure.Server
    }
}

private fun firstFieldMessage(error: JSONObject): String? {
    val fields = error.optJSONObject("fields") ?: return null
    val keys = fields.keys()
    return if (keys.hasNext()) fields.optString(keys.next()).ifBlank { null } else null
}

data class Option(val id: Long, val name: String)
data class WalletOption(val id: Long, val name: String, val balanceText: String, val openingDate: String, val feeEnabled: Boolean)
data class Summary(val today: String, val todayText: String, val monthText: String, val budgetLeftText: String?)

data class QuickContext(
    val language: String,
    val currencySymbol: String,
    val wallets: List<WalletOption>,
    val categories: List<Option>,
    val incomeSources: List<Option>,
    val summary: Summary,
)

fun parseSummary(o: JSONObject) = Summary(
    today = o.getString("today"),
    todayText = o.getString("todayExpensesText"),
    monthText = o.getString("monthExpensesText"),
    budgetLeftText = if (o.isNull("monthBudgetRemainingText")) null else o.optString("monthBudgetRemainingText"),
)

/** The `data` of GET /api/quick-entry. */
fun parseContext(data: JSONObject): QuickContext {
    fun options(a: JSONArray) = (0 until a.length()).map { a.getJSONObject(it) }.map { Option(it.getLong("id"), it.getString("name")) }
    val wallets = data.getJSONArray("wallets")
    return QuickContext(
        language = if (data.optString("language") == "en") "en" else "ar",
        currencySymbol = data.optString("currencySymbol"),
        wallets = (0 until wallets.length()).map { wallets.getJSONObject(it) }.map {
            WalletOption(it.getLong("id"), it.getString("name"), it.getString("balanceText"), it.getString("openingDate"), it.optBoolean("feeEnabled"))
        },
        categories = options(data.getJSONArray("categories")),
        incomeSources = options(data.getJSONArray("incomeSources")),
        summary = parseSummary(data.getJSONObject("summary")),
    )
}

/** The form's own texts, in the account's language (the server's answers are already in it). */
object Strings {
    private val ar = mapOf(
        "title" to "إضافة سريعة",
        "expense" to "مصروف",
        "income" to "دخل",
        "amount" to "المبلغ",
        "category" to "التصنيف",
        "source" to "مصدر الدخل",
        "wallet" to "المحفظة",
        "note" to "ملاحظة (اختياري)",
        "date" to "التاريخ",
        "today" to "اليوم",
        "yesterday" to "أمس",
        "pick_date" to "تاريخ آخر",
        "save" to "حفظ",
        "saving" to "جارٍ الحفظ…",
        "cancel" to "إلغاء",
        "ok" to "تم",
        "apply_fee" to "تطبيق رسوم المحفظة على هذا المصروف",
        "loading" to "جارٍ التحميل…",
        "retry" to "إعادة المحاولة",
        "open_app" to "فتح التطبيق",
        "err_amount" to "أدخل مبلغاً صحيحاً أكبر من صفر (رقمان عشريان على الأكثر)",
        "err_category" to "اختر التصنيف",
        "err_source" to "اختر مصدر الدخل",
        "err_wallet" to "اختر المحفظة",
        "err_network" to "تعذر الاتصال بالخادم، ولم يتأكد الحفظ. اضغط «حفظ» مرة أخرى عند عودة الاتصال — لن تُسجَّل العملية مرتين.",
        "err_load" to "تعذر الاتصال بالخادم. يحتاج تسجيل العملية إلى اتصال بالإنترنت.",
        "err_unauthorized" to "انتهى ربط الويدجت بحسابك. افتح التطبيق ← الإعدادات ← ويدجت الإضافة السريعة واربطه مرة أخرى. لم يتم حفظ العملية.",
        "err_rate" to "محاولات كثيرة، حاول مرة أخرى بعد قليل. لم يتم حفظ العملية.",
        "err_server" to "تعذر الحفظ بسبب خطأ في الخادم. لم يتم حفظ العملية — حاول مرة أخرى.",
        "not_linked" to "الويدجت غير مربوط بحساب بعد. افتح التطبيق ← الإعدادات ← ويدجت الإضافة السريعة.",
        "no_wallets" to "لا توجد محفظة نشطة. أضف محفظة من التطبيق أولاً.",
        "already_saved" to "هذه العملية محفوظة من قبل — لم تُسجَّل مرة أخرى.",
        "wallet_balance" to "الرصيد الآن: %s",
        "widget_add" to "إضافة",
        "widget_add_label" to "إضافة مصروف أو دخل",
        "widget_today" to "مصروف اليوم",
        "widget_budget_left" to "المتبقي من الميزانية",
        "widget_hidden" to "••••",
        "widget_not_linked" to "اربط الويدجت من التطبيق",
    )
    private val en = mapOf(
        "title" to "Quick add",
        "expense" to "Expense",
        "income" to "Income",
        "amount" to "Amount",
        "category" to "Category",
        "source" to "Income source",
        "wallet" to "Wallet",
        "note" to "Note (optional)",
        "date" to "Date",
        "today" to "Today",
        "yesterday" to "Yesterday",
        "pick_date" to "Other date",
        "save" to "Save",
        "saving" to "Saving…",
        "cancel" to "Cancel",
        "ok" to "OK",
        "apply_fee" to "Apply the wallet's fee to this expense",
        "loading" to "Loading…",
        "retry" to "Retry",
        "open_app" to "Open the app",
        "err_amount" to "Enter a valid amount greater than zero (at most two decimals)",
        "err_category" to "Choose a category",
        "err_source" to "Choose an income source",
        "err_wallet" to "Choose a wallet",
        "err_network" to "Couldn't reach the server, so the save isn't confirmed. Tap “Save” again once you're online — it won't be recorded twice.",
        "err_load" to "Couldn't reach the server. Recording an entry needs an internet connection.",
        "err_unauthorized" to "The widget is no longer linked to your account. Open the app → Settings → Quick-add widget and link it again. Nothing was saved.",
        "err_rate" to "Too many attempts — try again in a moment. Nothing was saved.",
        "err_server" to "A server error prevented saving. Nothing was saved — try again.",
        "not_linked" to "The widget isn't linked to an account yet. Open the app → Settings → Quick-add widget.",
        "no_wallets" to "There's no active wallet. Add one in the app first.",
        "already_saved" to "This entry was already saved — it wasn't recorded again.",
        "wallet_balance" to "Balance now: %s",
        "widget_add" to "Add",
        "widget_add_label" to "Add an expense or income",
        "widget_today" to "Spent today",
        "widget_budget_left" to "Budget left",
        "widget_hidden" to "••••",
        "widget_not_linked" to "Link the widget in the app",
    )

    val keys: Set<String> get() = ar.keys

    fun get(lang: String, key: String): String = (if (lang == "en") en else ar)[key] ?: ar[key] ?: key

    fun failure(lang: String, f: Failure): String = when (f) {
        Failure.Network -> get(lang, "err_network")
        Failure.Unauthorized -> get(lang, "err_unauthorized")
        Failure.RateLimited -> get(lang, "err_rate")
        Failure.Server -> get(lang, "err_server")
        is Failure.Rejected -> f.message
    }

    /** For tests: the keys each language is missing. */
    internal fun missing(): Pair<Set<String>, Set<String>> = (en.keys - ar.keys) to (ar.keys - en.keys)
}
