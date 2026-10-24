import Capacitor
import Foundation
import WidgetKit

/// The web app's side of the widget (apps/web/src/native/widget.ts) — same methods as Android's
/// QuickEntryWidgetPlugin.kt. The token goes to the Keychain and is never returned to the page.
@objc(QuickEntryWidgetPlugin)
public class QuickEntryWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QuickEntryWidgetPlugin"
    public let jsName = "QuickEntryWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "link", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unlink", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refresh", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAmountsHidden", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pin", returnType: CAPPluginReturnPromise),
    ]
    private let store = WidgetStore.shared

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["linked": store.linked, "baseUrl": store.baseUrl as Any])
    }

    @objc func link(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), token.hasPrefix("pfmd_"),
              let baseUrl = call.getString("baseUrl"), baseUrl.hasPrefix("https://") || baseUrl.hasPrefix("http://"),
              let deviceId = call.getInt("deviceId") else {
            call.reject("invalid link")
            return
        }
        do {
            try store.link(token: token, baseUrl: baseUrl, deviceId: deviceId)
        } catch {
            call.reject("keychain", nil, error)
            return
        }
        Task {
            _ = await QuickEntryAPI().context()
            WidgetCenter.shared.reloadAllTimelines()
            call.resolve()
        }
    }

    @objc func unlink(_ call: CAPPluginCall) {
        let deviceId = store.deviceId
        store.unlink()
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve(["deviceId": deviceId as Any])
    }

    @objc func refresh(_ call: CAPPluginCall) {
        guard store.linked else { return call.resolve() }
        Task {
            _ = await QuickEntryAPI().context()
            WidgetCenter.shared.reloadAllTimelines()
            call.resolve()
        }
    }

    /// iOS has no API to place a widget: the user adds it from the widget gallery.
    @objc func pin(_ call: CAPPluginCall) {
        call.resolve(["requested": false])
    }

    @objc func setAmountsHidden(_ call: CAPPluginCall) {
        store.amountsHidden = call.getBool("hidden", false)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}
