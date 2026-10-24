package app.mali.finance.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * The web app's side of the widget (apps/web/src/native/widget.ts): link it with a device token
 * the signed-in app just received, unlink it, report whether it's linked, redraw it, and follow
 * the app's privacy mode. The token is handed to WidgetStore (Keystore-encrypted) and never
 * returned to the web page.
 */
@CapacitorPlugin(name = "QuickEntryWidget")
class QuickEntryWidgetPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val store by lazy { WidgetStore(context) }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(JSObject().put("linked", store.linked).put("baseUrl", store.baseUrl))
    }

    @PluginMethod
    fun link(call: PluginCall) {
        val token = call.getString("token")
        val baseUrl = call.getString("baseUrl")
        val deviceId = call.getInt("deviceId")?.toLong()
        if (token == null || !token.startsWith("pfmd_") || baseUrl == null || deviceId == null || !(baseUrl.startsWith("https://") || baseUrl.startsWith("http://"))) {
            call.reject("invalid link")
            return
        }
        store.link(token, baseUrl, deviceId)
        scope.launch {
            // First figures for the widget (it's still linked if this fails: the form loads them itself).
            QuickEntryApi(store).context()
            QuickEntryWidget.refreshAll(context)
            call.resolve()
        }
    }

    @PluginMethod
    fun unlink(call: PluginCall) {
        val deviceId = store.deviceId
        store.unlink()
        scope.launch {
            QuickEntryWidget.refreshAll(context)
            call.resolve(JSObject().put("deviceId", deviceId))
        }
    }

    @PluginMethod
    fun refresh(call: PluginCall) {
        if (!store.linked) {
            call.resolve()
            return
        }
        scope.launch {
            QuickEntryApi(store).context()
            QuickEntryWidget.refreshAll(context)
            call.resolve()
        }
    }

    /** Ask the launcher to place the widget (the user confirms in the system's own dialog). */
    @PluginMethod
    fun pin(call: PluginCall) {
        val manager = AppWidgetManager.getInstance(context)
        val requested = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.isRequestPinAppWidgetSupported &&
            manager.requestPinAppWidget(ComponentName(context, QuickEntryWidgetReceiver::class.java), null, null)
        call.resolve(JSObject().put("requested", requested))
    }

    @PluginMethod
    fun setAmountsHidden(call: PluginCall) {
        store.amountsHidden = call.getBoolean("hidden", false) == true
        scope.launch {
            QuickEntryWidget.refreshAll(context)
            call.resolve()
        }
    }
}
