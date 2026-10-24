import Capacitor
import SwiftUI
import UIKit

/// The web app's view controller, plus the app's own plugin and the native quick-entry sheet the
/// widget's "+" opens (mali-quick://add). The sheet appears straight away, over the web app,
/// without waiting for it — it needs nothing from the page.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(QuickEntryWidgetPlugin())
    }

    func presentQuickEntry() {
        if presentedViewController is UIHostingController<QuickEntryView> { return }
        presentedViewController?.dismiss(animated: false)
        let sheet = UIHostingController(rootView: QuickEntryView(onClose: { [weak self] in self?.dismiss(animated: true) }))
        if let s = sheet.sheetPresentationController {
            s.detents = [.medium(), .large()]
            s.prefersGrabberVisible = true
        }
        present(sheet, animated: true)
    }

    /// Whether a link is the widget's quick-entry link.
    static func isQuickEntry(_ url: URL) -> Bool { url.scheme == QuickEntryConfig.quickEntryURL.scheme && url.host == QuickEntryConfig.quickEntryURL.host }
}
