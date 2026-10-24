package app.mali.finance.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.currentState
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import app.mali.finance.R
import org.json.JSONObject

/**
 * The home-screen widget: the app's "+" (same round brand button as the add button inside the app)
 * opening the quick-entry form, and — on wider sizes — today's spending and what's left of the
 * month's budget. Figures come from the last server answer (cached), are refreshed whenever an
 * entry is saved or the app goes to the background, and are hidden while the app's privacy mode is
 * on. Nothing here talks to the network: drawing the widget is instant and never fails.
 */
class QuickEntryWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val store = WidgetStore(context)
        // Read inside the content, after the revision (Glance state): while the widget's session is
        // alive, refreshAll() changes the revision and only that recomposes it with the new figures.
        provideContent {
            currentState(REVISION)
            val summary = store.cachedSummary?.let { runCatching { parseSummary(JSONObject(it)) }.getOrNull() }
            Content(store.language, store.linked, summary, store.amountsHidden)
        }
    }

    @Composable
    private fun Content(lang: String, linked: Boolean, summary: Summary?, hidden: Boolean) {
        val wide = LocalSize.current.width >= WIDE.width
        val open = actionStartActivity<QuickEntryActivity>()
        val surface = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF14171C))
        val ink = ColorProvider(day = Color(0xFF0F172A), night = Color(0xFFF1F5F9))
        val muted = ColorProvider(day = Color(0xFF64748B), night = Color(0xFF94A3B8))
        val addLabel = Strings.get(lang, "widget_add_label")
        Box(
            modifier = GlanceModifier.fillMaxSize().background(surface).cornerRadius(24.dp).padding(10.dp).clickable(open),
            contentAlignment = Alignment.Center,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = GlanceModifier.semantics { contentDescription = addLabel }) {
                Box(
                    modifier = GlanceModifier.size(56.dp).background(ImageProvider(R.drawable.widget_add_background)).cornerRadius(28.dp).clickable(open),
                    contentAlignment = Alignment.Center,
                ) {
                    Image(provider = ImageProvider(R.drawable.widget_plus), contentDescription = addLabel, modifier = GlanceModifier.size(28.dp))
                }
                if (wide) {
                    Spacer(GlanceModifier.width(12.dp))
                    Column {
                        if (!linked || summary == null) {
                            Text(Strings.get(lang, if (linked) "widget_add_label" else "widget_not_linked"), style = TextStyle(color = ink, fontSize = 14.sp, fontWeight = FontWeight.Medium))
                        } else {
                            val mask = Strings.get(lang, "widget_hidden")
                            Text(Strings.get(lang, "widget_today"), style = TextStyle(color = muted, fontSize = 12.sp))
                            Text(if (hidden) mask else summary.todayText, style = TextStyle(color = ink, fontSize = 16.sp, fontWeight = FontWeight.Bold))
                            summary.budgetLeftText?.let {
                                Text("${Strings.get(lang, "widget_budget_left")}: ${if (hidden) mask else it}", style = TextStyle(color = muted, fontSize = 12.sp))
                            }
                        }
                    }
                }
            }
        }
    }

    companion object {
        private val SMALL = DpSize(72.dp, 72.dp)
        private val WIDE = DpSize(160.dp, 72.dp)

        /** Redraw every placed widget with the latest cached figures (after a save, a link, the app going to the background). */
        suspend fun refreshAll(context: Context) {
            val widget = QuickEntryWidget()
            for (id in GlanceAppWidgetManager(context).getGlanceIds(QuickEntryWidget::class.java)) {
                updateAppWidgetState(context, id) { it[REVISION] = System.nanoTime() }
                widget.update(context, id)
            }
        }

        private val REVISION = longPreferencesKey("revision")
    }
}

class QuickEntryWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickEntryWidget()
}
