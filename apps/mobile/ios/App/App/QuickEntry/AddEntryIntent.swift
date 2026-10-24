import AppIntents
import WidgetKit

// "Add an expense" for Shortcuts, Siri and the Action button: iOS asks for the amount, category
// and wallet in its own system UI and the entry is saved without opening the app at all. (A
// home-screen widget can't contain a text field on iOS — this is the system's way to type into
// a quick action.) Same request and rules as the quick-entry sheet.

@available(iOS 16.0, *)
struct CategoryEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Category"
    static var defaultQuery = CategoryQuery()
    let id: Int
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

@available(iOS 16.0, *)
struct CategoryQuery: EntityQuery {
    func entities(for identifiers: [Int]) async throws -> [CategoryEntity] { try await suggestedEntities().filter { identifiers.contains($0.id) } }
    func suggestedEntities() async throws -> [CategoryEntity] {
        let ctx = await freshContext()
        return (ctx?.categories ?? []).map { CategoryEntity(id: $0.id, name: $0.name) }
    }
}

@available(iOS 16.0, *)
struct WalletEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Wallet"
    static var defaultQuery = WalletQuery()
    let id: Int
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

@available(iOS 16.0, *)
struct WalletQuery: EntityQuery {
    func entities(for identifiers: [Int]) async throws -> [WalletEntity] { try await suggestedEntities().filter { identifiers.contains($0.id) } }
    func suggestedEntities() async throws -> [WalletEntity] {
        let ctx = await freshContext()
        return (ctx?.wallets ?? []).map { WalletEntity(id: $0.id, name: $0.name) }
    }
}

/// The server's lists, or the last ones seen when offline.
private func freshContext() async -> QuickContext? {
    if case .success(let c) = await QuickEntryAPI().context() { return c }
    return WidgetStore.shared.cachedContext
}

@available(iOS 16.0, *)
struct AddExpenseIntent: AppIntent {
    static var title: LocalizedStringResource = "Add an expense"
    static var description = IntentDescription("Record an expense in Mali without opening the app.")
    static var openAppWhenRun = false

    @Parameter(title: "Amount") var amount: Double
    @Parameter(title: "Category") var category: CategoryEntity
    @Parameter(title: "Wallet") var wallet: WalletEntity
    @Parameter(title: "Note") var note: String?

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let store = WidgetStore.shared
        let lang = store.language
        guard store.linked else { return .result(dialog: "\(Strings.get(lang, "not_linked"))") }
        // Two decimals exactly, never a float's rounding.
        let text = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), amount)
        guard let value = normalizeAmount(text) else { return .result(dialog: "\(Strings.get(lang, "err_amount"))") }
        // One requestId for this run: its retries can't record the entry twice.
        let entry = Entry(kind: .expense, amount: value, walletId: wallet.id, refId: category.id, date: nil, notes: note, applyFee: true, requestId: UUID().uuidString)
        switch await QuickEntryAPI().save(entry) {
        case .success(let saved):
            WidgetCenter.shared.reloadAllTimelines()
            return .result(dialog: "\(saved.message)")
        case .failure(let f):
            if f == .unauthorized { store.unlink(); WidgetCenter.shared.reloadAllTimelines() }
            return .result(dialog: "\(Strings.failure(lang, f))")
        }
    }
}

@available(iOS 16.0, *)
struct MaliShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AddExpenseIntent(), phrases: ["Add an expense in \(.applicationName)", "سجّل مصروف في \(.applicationName)"], shortTitle: "Add expense", systemImageName: "plus.circle.fill")
    }
}
