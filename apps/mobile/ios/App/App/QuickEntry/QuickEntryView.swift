import SwiftUI
import WidgetKit

/// The native quick-entry form (iOS): the same fields and rules as Android's QuickEntryActivity.
/// Success is shown only after the server confirms the save; a failed save keeps what was typed and
/// "Save" again resends the same requestId (never recorded twice). Nothing is queued offline.
struct QuickEntryView: View {
    let onClose: () -> Void
    private let store = WidgetStore.shared
    private let api = QuickEntryAPI()

    @State private var ctx: QuickContext? = WidgetStore.shared.cachedContext
    @State private var linked = WidgetStore.shared.linked
    @State private var loadFailure: Failure?
    @State private var loading = true

    @State private var kind: EntryKind = .expense
    @State private var amount = ""
    @State private var notes = ""
    @State private var walletId = 0
    @State private var refId = 0
    @State private var date = Date()
    @State private var applyFee = true
    @State private var requestId = UUID().uuidString
    @State private var saving = false
    @State private var error: String?
    @State private var done: String?

    private var lang: String { ctx?.lang ?? store.language }
    private func s(_ key: String) -> String { Strings.get(lang, key) }

    var body: some View {
        NavigationView {
            content
                .navigationTitle(s("title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(s("cancel"), action: onClose).disabled(saving) } }
        }
        .environment(\.layoutDirection, lang == "en" ? .leftToRight : .rightToLeft)
        .environment(\.locale, Locale(identifier: lang == "en" ? "en" : "ar"))
        .task { await load() }
        .alert(done ?? "", isPresented: Binding(get: { done != nil }, set: { if !$0 { onClose() } })) {
            Button("OK") { onClose() }
        }
    }

    @ViewBuilder private var content: some View {
        if !linked {
            notice(s(loadFailure == .unauthorized ? "err_unauthorized" : "not_linked"))
        } else if let ctx {
            if ctx.wallets.isEmpty { notice(s("no_wallets")) } else { form(ctx) }
        } else if loading {
            ProgressView(s("loading"))
        } else {
            VStack(spacing: 16) {
                notice(s(loadFailure == .network ? "err_load" : "err_server"))
                Button(s("retry")) { Task { await load() } }.buttonStyle(.borderedProminent)
            }
        }
    }

    private func notice(_ text: String) -> some View {
        Text(text).multilineTextAlignment(.center).padding().accessibilityAddTraits(.updatesFrequently)
    }

    private func form(_ ctx: QuickContext) -> some View {
        let refs = kind == .expense ? ctx.categories : ctx.incomeSources
        let wallet = ctx.wallets.first { $0.id == walletId } ?? ctx.wallets[0]
        return Form {
            Picker("", selection: $kind) {
                Text(s("expense")).tag(EntryKind.expense)
                Text(s("income")).tag(EntryKind.income)
            }
            .pickerStyle(.segmented)
            .onChange(of: kind) { k in
                let last = store.lastRefId(k)
                refId = (k == .expense ? ctx.categories : ctx.incomeSources).contains { $0.id == last } ? last : 0
            }
            Section(s("amount") + " (\(ctx.currencySymbol))") {
                TextField(s("amount"), text: $amount).keyboardType(.decimalPad).font(.title2).accessibilityLabel(s("amount"))
            }
            Section {
                Picker(s(kind == .expense ? "category" : "source"), selection: $refId) {
                    Text("—").tag(0)
                    ForEach(refs) { Text($0.name).tag($0.id) }
                }
                Picker(s("wallet"), selection: $walletId) {
                    ForEach(ctx.wallets) { w in Text("\(w.name) · \(w.balanceText)").tag(w.id) }
                }
                if kind == .expense && wallet.feeEnabled { Toggle(s("apply_fee"), isOn: $applyFee) }
                DatePicker(s("date"), selection: $date, displayedComponents: .date)
                TextField(s("note"), text: $notes)
            }
            if let error { Section { Text(error).foregroundColor(.red).accessibilityAddTraits(.updatesFrequently) } }
            Section {
                Button { Task { await save(ctx) } } label: {
                    HStack { Spacer(); if saving { ProgressView(); Text(s("saving")) } else { Text(s("save")).bold() }; Spacer() }
                        .frame(minHeight: 44)
                }
                .disabled(saving)
            }
        }
        .disabled(saving)
    }

    private func load() async {
        guard linked else { loading = false; return }
        loading = true
        switch await api.context() {
        case .success(let c):
            ctx = c
            loadFailure = nil
            if walletId == 0 || !c.wallets.contains(where: { $0.id == walletId }) {
                walletId = c.wallets.contains { $0.id == store.lastWalletId } ? store.lastWalletId : (c.wallets.first?.id ?? 0)
            }
            if refId == 0, c.categories.contains(where: { $0.id == store.lastRefId(.expense) }) { refId = store.lastRefId(.expense) }
            if let d = Self.day.date(from: c.summary.today), !Calendar.current.isDate(date, inSameDayAs: d), date > d { date = d }
        case .failure(let f):
            loadFailure = f
            if f == .unauthorized {
                store.unlink()
                linked = false
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
        loading = false
    }

    private func save(_ ctx: QuickContext) async {
        guard let value = normalizeAmount(amount) else { error = s("err_amount"); return }
        guard refId > 0 else { error = s(kind == .expense ? "err_category" : "err_source"); return }
        guard walletId > 0 else { error = s("err_wallet"); return }
        error = nil
        saving = true
        let entry = Entry(kind: kind, amount: value, walletId: walletId, refId: refId, date: Self.day.string(from: date), notes: notes, applyFee: applyFee, requestId: requestId)
        switch await api.save(entry) {
        case .success(let saved):
            store.lastWalletId = walletId
            store.setLastRefId(kind, refId)
            // Fresh balances for the next time the sheet opens (it starts from this cache).
            _ = await api.context()
            WidgetCenter.shared.reloadAllTimelines()
            var text = saved.message
            if !saved.created { text += "\n" + s("already_saved") }
            text += "\n" + String(format: s("wallet_balance"), saved.walletBalanceText)
            requestId = UUID().uuidString
            done = text
        case .failure(let f):
            error = Strings.failure(lang, f)
            if f == .unauthorized {
                store.unlink()
                linked = false
                loadFailure = .unauthorized
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
        saving = false
    }

    /// The API's calendar dates (yyyy-MM-dd, Gregorian).
    static let day: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
}
