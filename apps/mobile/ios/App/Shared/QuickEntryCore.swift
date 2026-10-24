// Shared by the app (quick-entry sheet, Shortcuts / Siri intent, Capacitor plugin) and the widget
// extension. The same rules as Android's QuickEntryLogic.kt / WidgetStore.kt / QuickEntryApi.kt:
// every financial rule stays on the server; this only prepares requests and explains answers.

import Foundation
import Security

enum QuickEntryConfig {
    /// App Group shared by the app and the widget (cached figures, language, privacy).
    static let appGroup = "group.app.mali.finance"
    /// Keychain access group shared by both targets ($(AppIdentifierPrefix)app.mali.finance.shared, from Info.plist).
    static var keychainGroup: String? { Bundle.main.object(forInfoDictionaryKey: "PFMKeychainGroup") as? String }
    /// The widget's "+" opens the quick-entry sheet through this link.
    static let quickEntryURL = URL(string: "mali-quick://add")!
    static let widgetKind = "QuickEntryWidget"
}

// MARK: - Amount, request body, failures

/// The amount as the API expects it, or nil when it isn't a positive amount with at most two decimals.
/// Accepts Arabic-Indic / Persian digits, the Arabic decimal separator and a decimal comma.
func normalizeAmount(_ input: String) -> String? {
    var out = ""
    for scalar in input.trimmingCharacters(in: .whitespaces).unicodeScalars {
        switch scalar.value {
        case 0x30...0x39: out.unicodeScalars.append(scalar)
        case 0x660...0x669: out.append(String(scalar.value - 0x660))
        case 0x6F0...0x6F9: out.append(String(scalar.value - 0x6F0))
        case 0x2E, 0x66B, 0x2C: out.append(".")
        case 0x20, 0xA0, 0x66C, 0x2009, 0x202F: continue
        default: return nil
        }
    }
    guard out.range(of: #"^\d{1,12}(\.\d{1,2})?$"#, options: .regularExpression) != nil else { return nil }
    guard out.contains(where: { $0 != "0" && $0 != "." }) else { return nil }
    var trimmed = String(out.drop(while: { $0 == "0" }))
    if trimmed.isEmpty || trimmed.hasPrefix(".") { trimmed = "0" + trimmed }
    return trimmed
}

enum EntryKind: String, Codable, CaseIterable { case expense, income }

struct Entry {
    var kind: EntryKind
    var amount: String
    var walletId: Int
    /// Category (expense) or income source (income).
    var refId: Int
    var date: String?
    var notes: String?
    var applyFee: Bool
    /// One per entry; every retry of it sends the same one (the server saves it once).
    var requestId: String

    var body: [String: Any] {
        var b: [String: Any] = ["kind": kind.rawValue, "amount": amount, "walletId": walletId, "requestId": requestId]
        if kind == .expense {
            b["categoryId"] = refId
            b["applyFee"] = applyFee
        } else {
            b["incomeSourceId"] = refId
        }
        if let date { b["date"] = date }
        if let notes, !notes.trimmingCharacters(in: .whitespaces).isEmpty { b["notes"] = notes.trimmingCharacters(in: .whitespaces) }
        return b
    }
}

enum Failure: Error, Equatable {
    /// No answer: the request may or may not have arrived. Retrying with the same requestId is safe.
    case network
    /// The link was revoked / expired: link the widget again from the app.
    case unauthorized
    case rateLimited
    case server
    /// The server refused the entry: its own message, in the account's language.
    case rejected(String)
}

/// A 5xx carrying the API's own error body: the API answered and rolled back (nothing saved). Any
/// other 5xx (a proxy / gateway page): no answer from the API — unknown outcome, retried with the same requestId.
func classify(status: Int, body: Data?) -> Failure {
    var error: [String: Any]?
    if let body, let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] { error = json["error"] as? [String: Any] }
    var message: String?
    if let fields = error?["fields"] as? [String: Any], let first = fields.values.first as? String, !first.isEmpty {
        message = first
    } else if let m = error?["message"] as? String, !m.isEmpty {
        message = m
    }
    switch status {
    case 401: return .unauthorized
    case 429: return .rateLimited
    case 500...: return error != nil ? .server : .network
    case 400..<500: return message.map(Failure.rejected) ?? .server
    default: return .server
    }
}

// MARK: - Server data

struct WalletOption: Codable, Hashable, Identifiable { let id: Int; let name: String; let balanceText: String; let openingDate: String; let feeEnabled: Bool }
struct Option: Codable, Hashable, Identifiable { let id: Int; let name: String }
struct Summary: Codable, Hashable {
    let today: String
    let todayExpensesText: String
    let monthExpensesText: String
    let monthBudgetRemainingText: String?
}
struct QuickContext: Codable {
    let language: String
    let currencySymbol: String
    let wallets: [WalletOption]
    let categories: [Option]
    let incomeSources: [Option]
    let summary: Summary
    var lang: String { language == "en" ? "en" : "ar" }
}
struct Saved: Codable { let created: Bool; let message: String; let walletBalanceText: String; let summary: Summary }

// MARK: - Storage

/// The device token in the Keychain (this device only, shared with the widget's access group);
/// everything else — never a secret — in the App Group.
final class WidgetStore {
    static let shared = WidgetStore()
    private let defaults = UserDefaults(suiteName: QuickEntryConfig.appGroup) ?? .standard
    private let account = "quick-entry-device-token"

    var baseUrl: String? { defaults.string(forKey: "baseUrl") }
    var deviceId: Int? { let id = defaults.integer(forKey: "deviceId"); return id > 0 ? id : nil }
    var linked: Bool { baseUrl != nil && token() != nil }

    var amountsHidden: Bool {
        get { defaults.bool(forKey: "amountsHidden") }
        set { defaults.set(newValue, forKey: "amountsHidden") }
    }
    var language: String {
        get { defaults.string(forKey: "language") ?? (Locale.preferredLanguages.first?.hasPrefix("en") == true ? "en" : "ar") }
        set { defaults.set(newValue, forKey: "language") }
    }
    var cachedContext: QuickContext? {
        get { defaults.data(forKey: "context").flatMap { try? JSONDecoder().decode(QuickContext.self, from: $0) } }
        set { defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "context") }
    }
    var cachedSummary: Summary? {
        get { defaults.data(forKey: "summary").flatMap { try? JSONDecoder().decode(Summary.self, from: $0) } }
        set { defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "summary") }
    }
    var lastWalletId: Int {
        get { defaults.integer(forKey: "lastWallet") }
        set { defaults.set(newValue, forKey: "lastWallet") }
    }
    func lastRefId(_ kind: EntryKind) -> Int { defaults.integer(forKey: "lastRef." + kind.rawValue) }
    func setLastRefId(_ kind: EntryKind, _ id: Int) { defaults.set(id, forKey: "lastRef." + kind.rawValue) }

    func link(token: String, baseUrl: String, deviceId: Int) throws {
        unlink()
        var query = keychainQuery()
        query[kSecValueData as String] = Data(token.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        defaults.set(baseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forKey: "baseUrl")
        defaults.set(deviceId, forKey: "deviceId")
    }

    func token() -> String? {
        var query = keychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Forget the link and everything cached (the server-side token is revoked by the caller when it can be).
    func unlink() {
        SecItemDelete(keychainQuery() as CFDictionary)
        for key in ["baseUrl", "deviceId", "context", "summary", "lastWallet", "lastRef.expense", "lastRef.income"] { defaults.removeObject(forKey: key) }
    }

    private func keychainQuery() -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.mali.finance.widget", kSecAttrAccount as String: account]
        if let group = QuickEntryConfig.keychainGroup { q[kSecAttrAccessGroup as String] = group }
        return q
    }
}

// MARK: - API

/// The quick-entry API with the device token (Authorization: Bearer). A save is retried only after
/// a lost connection and always with the same requestId, so it can never be recorded twice.
struct QuickEntryAPI {
    var store = WidgetStore.shared

    func context() async -> Result<QuickContext, Failure> {
        switch await call("GET", "/api/quick-entry", nil) {
        case .success(let data):
            guard let ctx = try? JSONDecoder().decode(QuickContext.self, from: data) else { return .failure(.server) }
            store.cachedContext = ctx
            store.cachedSummary = ctx.summary
            store.language = ctx.lang
            return .success(ctx)
        case .failure(let f):
            return .failure(f)
        }
    }

    func save(_ entry: Entry) async -> Result<Saved, Failure> {
        var last: Result<Data, Failure> = .failure(.network)
        for attempt in 0...2 {
            if attempt > 0 { try? await Task.sleep(nanoseconds: UInt64(800_000_000 * attempt)) }
            last = await call("POST", "/api/quick-entry", entry.body)
            if case .failure(.network) = last { continue }
            break
        }
        switch last {
        case .success(let data):
            guard let saved = try? JSONDecoder().decode(Saved.self, from: data) else { return .failure(.server) }
            store.cachedSummary = saved.summary
            return .success(saved)
        case .failure(let f):
            return .failure(f)
        }
    }

    /// The widget signs itself out (best effort).
    func unlinkOnServer() async { _ = await call("DELETE", "/api/quick-entry/device", nil) }

    /// The answer's `data`, as JSON bytes.
    private func call(_ method: String, _ path: String, _ body: [String: Any]?) async -> Result<Data, Failure> {
        guard let base = store.baseUrl, let token = store.token(), let url = URL(string: base + path) else { return .failure(.unauthorized) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { return .failure(.server) }
            if http.statusCode == 204 { return .success(Data("{}".utf8)) }
            guard (200..<300).contains(http.statusCode) else { return .failure(classify(status: http.statusCode, body: data)) }
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let inner = json["data"],
                  let bytes = try? JSONSerialization.data(withJSONObject: inner) else { return .failure(.server) }
            return .success(bytes)
        } catch {
            return .failure(.network)
        }
    }
}

// MARK: - Texts (the account's language; the server's own answers are already in it)

enum Strings {
    static let ar: [String: String] = [
        "title": "إضافة سريعة", "expense": "مصروف", "income": "دخل", "amount": "المبلغ", "category": "التصنيف",
        "source": "مصدر الدخل", "wallet": "المحفظة", "note": "ملاحظة (اختياري)", "date": "التاريخ", "save": "حفظ",
        "saving": "جارٍ الحفظ…", "cancel": "إلغاء", "apply_fee": "تطبيق رسوم المحفظة على هذا المصروف", "loading": "جارٍ التحميل…",
        "retry": "إعادة المحاولة",
        "err_amount": "أدخل مبلغاً صحيحاً أكبر من صفر (رقمان عشريان على الأكثر)",
        "err_category": "اختر التصنيف", "err_source": "اختر مصدر الدخل", "err_wallet": "اختر المحفظة",
        "err_network": "تعذر الاتصال بالخادم، ولم يتأكد الحفظ. اضغط «حفظ» مرة أخرى عند عودة الاتصال — لن تُسجَّل العملية مرتين.",
        "err_load": "تعذر الاتصال بالخادم. يحتاج تسجيل العملية إلى اتصال بالإنترنت.",
        "err_unauthorized": "انتهى ربط الويدجت بحسابك. افتح الإعدادات ← ويدجت الإضافة السريعة واربطه مرة أخرى. لم يتم حفظ العملية.",
        "err_rate": "محاولات كثيرة، حاول مرة أخرى بعد قليل. لم يتم حفظ العملية.",
        "err_server": "تعذر الحفظ بسبب خطأ في الخادم. لم يتم حفظ العملية — حاول مرة أخرى.",
        "not_linked": "الويدجت غير مربوط بحساب بعد. افتح الإعدادات ← ويدجت الإضافة السريعة.",
        "no_wallets": "لا توجد محفظة نشطة. أضف محفظة من التطبيق أولاً.",
        "already_saved": "هذه العملية محفوظة من قبل — لم تُسجَّل مرة أخرى.",
        "wallet_balance": "الرصيد الآن: %@",
        "widget_add_label": "إضافة مصروف أو دخل", "widget_today": "مصروف اليوم", "widget_budget_left": "المتبقي من الميزانية",
        "widget_hidden": "••••", "widget_not_linked": "اربط الويدجت من التطبيق",
        "widget_name": "إضافة سريعة", "widget_description": "زر + لتسجيل مصروف أو دخل بسرعة",
    ]
    static let en: [String: String] = [
        "title": "Quick add", "expense": "Expense", "income": "Income", "amount": "Amount", "category": "Category",
        "source": "Income source", "wallet": "Wallet", "note": "Note (optional)", "date": "Date", "save": "Save",
        "saving": "Saving…", "cancel": "Cancel", "apply_fee": "Apply the wallet's fee to this expense", "loading": "Loading…",
        "retry": "Retry",
        "err_amount": "Enter a valid amount greater than zero (at most two decimals)",
        "err_category": "Choose a category", "err_source": "Choose an income source", "err_wallet": "Choose a wallet",
        "err_network": "Couldn't reach the server, so the save isn't confirmed. Tap “Save” again once you're online — it won't be recorded twice.",
        "err_load": "Couldn't reach the server. Recording an entry needs an internet connection.",
        "err_unauthorized": "The widget is no longer linked to your account. Open Settings → Quick-add widget and link it again. Nothing was saved.",
        "err_rate": "Too many attempts — try again in a moment. Nothing was saved.",
        "err_server": "A server error prevented saving. Nothing was saved — try again.",
        "not_linked": "The widget isn't linked to an account yet. Open Settings → Quick-add widget.",
        "no_wallets": "There's no active wallet. Add one in the app first.",
        "already_saved": "This entry was already saved — it wasn't recorded again.",
        "wallet_balance": "Balance now: %@",
        "widget_add_label": "Add an expense or income", "widget_today": "Spent today", "widget_budget_left": "Budget left",
        "widget_hidden": "••••", "widget_not_linked": "Link the widget in the app",
        "widget_name": "Quick add", "widget_description": "A + button to record an expense or income quickly",
    ]

    static func get(_ lang: String, _ key: String) -> String { (lang == "en" ? en : ar)[key] ?? ar[key] ?? key }

    static func failure(_ lang: String, _ f: Failure) -> String {
        switch f {
        case .network: return get(lang, "err_network")
        case .unauthorized: return get(lang, "err_unauthorized")
        case .rateLimited: return get(lang, "err_rate")
        case .server: return get(lang, "err_server")
        case .rejected(let m): return m
        }
    }
}
