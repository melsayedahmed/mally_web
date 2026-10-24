package app.mali.finance.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuickEntryLogicTest {

    @Test
    fun amountsAreReadInEitherScript() {
        assertEquals("150", normalizeAmount("150"))
        assertEquals("150.5", normalizeAmount(" 150.5 "))
        assertEquals("150.50", normalizeAmount("١٥٠٫٥٠"))
        assertEquals("1250", normalizeAmount("١٬٢٥٠"))
        assertEquals("75.25", normalizeAmount("۷۵,۲۵"))
        assertEquals("0.5", normalizeAmount("0.5"))
        assertEquals("7", normalizeAmount("007"))
    }

    @Test
    fun amountsThatAreNotPositiveMoneyAreRefused() {
        for (bad in listOf("", "0", "0.00", "-5", "1.234", "abc", "1e3", "12.3.4", "١٥٠ج", "9999999999999")) {
            assertNull("\"$bad\" should be refused", normalizeAmount(bad))
        }
    }

    @Test
    fun anExpenseRequestCarriesItsCategoryFeeChoiceAndRequestId() {
        val json = entryJson(Entry(EntryKind.EXPENSE, "150", 3, 7, "2026-10-24", "  lunch ", false, "11111111-1111-4111-8111-111111111111"))
        assertEquals("expense", json.getString("kind"))
        assertEquals("150", json.getString("amount"))
        assertEquals(3L, json.getLong("walletId"))
        assertEquals(7L, json.getLong("categoryId"))
        assertFalse(json.getBoolean("applyFee"))
        assertFalse(json.has("incomeSourceId"))
        assertEquals("lunch", json.getString("notes"))
        assertEquals("11111111-1111-4111-8111-111111111111", json.getString("requestId"))
    }

    @Test
    fun anIncomeRequestUsesItsSourceAndOmitsEmptyFields() {
        val json = entryJson(Entry(EntryKind.INCOME, "1000", 3, 9, null, " ", true, "22222222-2222-4222-8222-222222222222"))
        assertEquals("income", json.getString("kind"))
        assertEquals(9L, json.getLong("incomeSourceId"))
        assertFalse(json.has("categoryId"))
        assertFalse(json.has("applyFee"))
        assertFalse(json.has("date"))
        assertFalse(json.has("notes"))
    }

    @Test
    fun serverAnswersAreExplained() {
        assertEquals(Failure.Unauthorized, classify(401, """{"error":{"code":"UNAUTHORIZED","message":"x"}}"""))
        assertEquals(Failure.RateLimited, classify(429, null))
        assertEquals(Failure.Server, classify(500, """{"error":{"code":"INTERNAL","message":"x"}}"""))
        // No answer from the API (a proxy / gateway page): unknown outcome, retried with the same requestId.
        assertEquals(Failure.Network, classify(500, "<html>"))
        assertEquals(Failure.Network, classify(502, null))
        assertEquals(Failure.Network, classify(504, "<html>timeout</html>"))
        assertEquals(Failure.Rejected("اختر التصنيف"), classify(400, """{"error":{"code":"VALIDATION","message":"بيانات غير صالحة","fields":{"categoryId":"اختر التصنيف"}}}"""))
        assertEquals(Failure.Rejected("الحساب موقوف"), classify(422, """{"error":{"code":"INVALID_STATE","message":"الحساب موقوف"}}"""))
        // A refused request is not a lost link: a 403 never unlinks the widget.
        assertEquals(Failure.Rejected("طلب غير مسموح"), classify(403, """{"error":{"code":"FORBIDDEN","message":"طلب غير مسموح"}}"""))
        assertEquals(Failure.Server, classify(404, "not json"))
    }

    @Test
    fun theContextIsRead() {
        val data = JSONObject(
            """{"language":"en","currencyCode":"USD","currencySymbol":"$",
               "wallets":[{"id":1,"name":"Cash","type":"cash","balance":"10.00","balanceText":"$10.00","openingDate":"2026-01-01","feeEnabled":true}],
               "categories":[{"id":4,"name":"Food"}],"incomeSources":[{"id":5,"name":"Salary"}],
               "summary":{"today":"2026-10-24","todayExpenses":"0.00","todayExpensesText":"$0.00","monthExpenses":"0.00","monthExpensesText":"$0.00",
                          "monthBudget":null,"monthBudgetRemaining":null,"monthBudgetRemainingText":null}}""",
        )
        val ctx = parseContext(data)
        assertEquals("en", ctx.language)
        assertEquals(listOf(WalletOption(1, "Cash", "$10.00", "2026-01-01", true)), ctx.wallets)
        assertEquals(listOf(Option(4, "Food")), ctx.categories)
        assertEquals("2026-10-24", ctx.summary.today)
        assertNull(ctx.summary.budgetLeftText)
    }

    @Test
    fun everyTextExistsInBothLanguages() {
        val (missingInAr, missingInEn) = Strings.missing()
        assertTrue("missing in Arabic: $missingInAr", missingInAr.isEmpty())
        assertTrue("missing in English: $missingInEn", missingInEn.isEmpty())
        for (key in Strings.keys) {
            assertFalse("English \"$key\" contains Arabic", Regex("[\\u0600-\\u06FF]").containsMatchIn(Strings.get("en", key)))
        }
        assertEquals(Strings.get("en", "err_network"), Strings.failure("en", Failure.Network))
        assertEquals("server says", Strings.failure("ar", Failure.Rejected("server says")))
    }
}
