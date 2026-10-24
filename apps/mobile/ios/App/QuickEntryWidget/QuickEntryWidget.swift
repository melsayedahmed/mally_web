import SwiftUI
import WidgetKit

// The home-screen widget (iOS): the app's round "+" (same brand gradient as the in-app add button)
// opening the native quick-entry sheet, and on the medium size today's spending and the budget
// left. Figures come from the App Group cache the app refreshes after every save (WidgetCenter
// reload) — the widget itself never calls the network or holds the token's value in memory longer
// than needed. Amounts are hidden while the app's privacy mode is on.

struct QuickEntryWidgetEntry: TimelineEntry {
    let date: Date
    let lang: String
    let linked: Bool
    let hidden: Bool
    let summary: Summary?
}

struct QuickEntryProvider: TimelineProvider {
    private func current() -> QuickEntryWidgetEntry {
        let store = WidgetStore.shared
        return QuickEntryWidgetEntry(date: Date(), lang: store.language, linked: store.linked, hidden: store.amountsHidden, summary: store.cachedSummary)
    }
    func placeholder(in context: Context) -> QuickEntryWidgetEntry {
        QuickEntryWidgetEntry(date: Date(), lang: WidgetStore.shared.language, linked: true, hidden: true, summary: nil)
    }
    func getSnapshot(in context: Context, completion: @escaping (QuickEntryWidgetEntry) -> Void) { completion(current()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<QuickEntryWidgetEntry>) -> Void) {
        // Redrawn by the app after each change; a fallback refresh after midnight resets "today".
        let next = Calendar.current.startOfDay(for: Date().addingTimeInterval(86_400))
        completion(Timeline(entries: [current()], policy: .after(next)))
    }
}

struct QuickEntryWidgetView: View {
    let entry: QuickEntryWidgetEntry
    @Environment(\.widgetFamily) private var family
    private func s(_ key: String) -> String { Strings.get(entry.lang, key) }

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle().fill(LinearGradient(colors: [Color(red: 0.075, green: 0.671, blue: 0.525), Color(red: 0.047, green: 0.431, blue: 0.349)], startPoint: .topLeading, endPoint: .bottomTrailing))
                Image(systemName: "plus").font(.system(size: 26, weight: .bold)).foregroundColor(.white)
            }
            .frame(width: 56, height: 56)
            .accessibilityLabel(s("widget_add_label"))
            if family != .systemSmall {
                VStack(alignment: .leading, spacing: 2) {
                    if !entry.linked {
                        Text(s("widget_not_linked")).font(.subheadline.weight(.medium))
                    } else if let summary = entry.summary {
                        Text(s("widget_today")).font(.caption).foregroundColor(.secondary)
                        Text(entry.hidden ? s("widget_hidden") : summary.todayExpensesText).font(.headline)
                        if let left = summary.monthBudgetRemainingText {
                            Text("\(s("widget_budget_left")): \(entry.hidden ? s("widget_hidden") : left)").font(.caption).foregroundColor(.secondary)
                        }
                    } else {
                        Text(s("widget_add_label")).font(.subheadline.weight(.medium))
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .environment(\.layoutDirection, entry.lang == "en" ? .leftToRight : .rightToLeft)
        .widgetURL(QuickEntryConfig.quickEntryURL)
        .modifier(WidgetBackground())
    }
}

/// iOS 17 requires a container background; earlier versions draw their own.
private struct WidgetBackground: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 17.0, *) {
            content.containerBackground(.background, for: .widget)
        } else {
            content.padding()
        }
    }
}

@main
struct QuickEntryWidgetBundle: WidgetBundle {
    var body: some Widget { QuickEntryWidget() }
}

struct QuickEntryWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = WidgetStore.shared.language
        return StaticConfiguration(kind: QuickEntryConfig.widgetKind, provider: QuickEntryProvider()) { entry in
            QuickEntryWidgetView(entry: entry)
        }
        .configurationDisplayName(Strings.get(lang, "widget_name"))
        .description(Strings.get(lang, "widget_description"))
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
