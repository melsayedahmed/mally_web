package app.mali.finance.widget

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

/**
 * The quick-entry form the widget's "+" opens: a small native window over the home screen (the
 * web app is not loaded). It asks only what an entry needs — expense or income, amount, category /
 * income source, wallet, optional note and date — and saves it through the server's quick-entry
 * route, which runs the app's own expense / income rules.
 *
 * Success is shown only after the server has confirmed the save. A failed save keeps everything
 * typed; "Save" again resends the same requestId, so a request that did arrive is never recorded
 * twice. Without a connection nothing is queued: the form says the entry was not saved.
 */
class QuickEntryActivity : ComponentActivity() {
    private lateinit var store: WidgetStore
    private lateinit var api: QuickEntryApi

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = WidgetStore(this)
        api = QuickEntryApi(store)
        setContent { Screen() }
    }

    private fun openApp() {
        packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        finish()
    }

    @Composable
    private fun Screen() {
        var ctx by remember { mutableStateOf(store.cachedContext?.let { runCatching { parseContext(JSONObject(it)) }.getOrNull() }) }
        var linked by remember { mutableStateOf(store.linked) }
        var loadError by remember { mutableStateOf<Failure?>(null) }
        var loading by remember { mutableStateOf(true) }
        val scope = rememberCoroutineScope()
        val lang = ctx?.language ?: store.language

        val reload: () -> Unit = {
            scope.launch {
                loading = true
                when (val r = api.context()) {
                    is Result.Ok -> {
                        ctx = r.value
                        loadError = null
                    }
                    is Result.Err -> {
                        loadError = r.failure
                        if (r.failure == Failure.Unauthorized) {
                            store.unlink()
                            linked = false
                            QuickEntryWidget.refreshAll(this@QuickEntryActivity)
                        }
                    }
                }
                loading = false
            }
        }
        LaunchedEffect(Unit) { if (linked) reload() else loading = false }

        val dark = isSystemInDarkTheme()
        val brand = Color(0xFF0B8A6D)
        val colors = if (dark) darkColorScheme(primary = Color(0xFF13AB86), surface = Color(0xFF14171C)) else lightColorScheme(primary = brand)
        MaterialTheme(colorScheme = colors) {
            CompositionLocalProvider(LocalLayoutDirection provides if (lang == "en") LayoutDirection.Ltr else LayoutDirection.Rtl) {
                Box(
                    Modifier.fillMaxSize().background(Color(0x99000000)).clickable(onClick = { finish() }),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Surface(
                        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                        modifier = Modifier.fillMaxWidth().clickable(enabled = false, onClick = {}).imePadding().navigationBarsPadding(),
                    ) {
                        Column(Modifier.padding(20.dp).verticalScroll(rememberScrollState())) {
                            Text(Strings.get(lang, "title"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(12.dp))
                            val current = ctx
                            when {
                                !linked -> Notice(lang, Strings.get(lang, if (loadError == Failure.Unauthorized) "err_unauthorized" else "not_linked"), "open_app") { openApp() }
                                current == null && loading -> Row(verticalAlignment = Alignment.CenterVertically) {
                                    CircularProgressIndicator(Modifier.size(24.dp))
                                    Spacer(Modifier.size(12.dp))
                                    Text(Strings.get(lang, "loading"))
                                }
                                current == null -> Notice(lang, Strings.get(lang, if (loadError == Failure.Network) "err_load" else "err_server"), "retry") { reload() }
                                current.wallets.isEmpty() -> Notice(lang, Strings.get(lang, "no_wallets"), "open_app") { openApp() }
                                else -> Form(current, lang, offline = loadError == Failure.Network) { failure ->
                                    if (failure == Failure.Unauthorized) {
                                        store.unlink()
                                        linked = false
                                        loadError = Failure.Unauthorized
                                        scope.launch { QuickEntryWidget.refreshAll(this@QuickEntryActivity) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun Notice(lang: String, text: String, action: String, onAction: () -> Unit) {
        Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) { Text(Strings.get(lang, action)) }
            TextButton(onClick = { finish() }, modifier = Modifier.heightIn(min = 48.dp)) { Text(Strings.get(lang, "cancel")) }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
    @Composable
    private fun Form(ctx: QuickContext, lang: String, offline: Boolean, onFailure: (Failure) -> Unit) {
        val scope = rememberCoroutineScope()
        var kindName by rememberSaveable { mutableStateOf(EntryKind.EXPENSE.name) }
        val kind = EntryKind.valueOf(kindName)
        val refs = if (kind == EntryKind.EXPENSE) ctx.categories else ctx.incomeSources
        var amount by rememberSaveable { mutableStateOf("") }
        var notes by rememberSaveable { mutableStateOf("") }
        var walletId by rememberSaveable { mutableStateOf(ctx.wallets.firstOrNull { it.id == store.lastWalletId }?.id ?: ctx.wallets.first().id) }
        var refId by rememberSaveable(kindName) { mutableStateOf(refs.firstOrNull { it.id == store.lastRefId(kind) }?.id ?: -1L) }
        var date by rememberSaveable { mutableStateOf(ctx.summary.today) }
        var applyFee by rememberSaveable { mutableStateOf(true) }
        // One per entry: kept across retries and rotation, so a repeated save is recognised by the server.
        var requestId by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
        var saving by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(if (offline) Strings.get(lang, "err_load") else null) }
        var amountError by remember { mutableStateOf(false) }
        var picking by remember { mutableStateOf(false) }
        val wallet = ctx.wallets.first { it.id == walletId }

        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            EntryKind.entries.forEachIndexed { i, k ->
                SegmentedButton(
                    selected = kind == k,
                    onClick = { if (!saving) kindName = k.name },
                    shape = SegmentedButtonDefaults.itemShape(i, EntryKind.entries.size),
                ) { Text(Strings.get(lang, if (k == EntryKind.EXPENSE) "expense" else "income")) }
            }
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = amount,
            onValueChange = {
                amount = it
                amountError = false
            },
            label = { Text("${Strings.get(lang, "amount")} (${ctx.currencySymbol})") },
            singleLine = true,
            isError = amountError,
            supportingText = if (amountError) ({ Text(Strings.get(lang, "err_amount")) }) else null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Next),
            textStyle = MaterialTheme.typography.headlineSmall,
            modifier = Modifier.fillMaxWidth(),
            enabled = !saving,
        )
        Spacer(Modifier.height(12.dp))
        Label(Strings.get(lang, if (kind == EntryKind.EXPENSE) "category" else "source"))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            refs.forEach { o ->
                FilterChip(selected = refId == o.id, onClick = { if (!saving) refId = o.id }, label = { Text(o.name) }, modifier = Modifier.heightIn(min = 48.dp))
            }
        }
        Spacer(Modifier.height(8.dp))
        Label(Strings.get(lang, "wallet"))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ctx.wallets.forEach { w ->
                FilterChip(selected = walletId == w.id, onClick = { if (!saving) walletId = w.id }, label = { Text("${w.name} · ${w.balanceText}") }, modifier = Modifier.heightIn(min = 48.dp))
            }
        }
        if (kind == EntryKind.EXPENSE && wallet.feeEnabled) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = !saving) { applyFee = !applyFee }) {
                Checkbox(checked = applyFee, onCheckedChange = { applyFee = it }, enabled = !saving)
                Text(Strings.get(lang, "apply_fee"), style = MaterialTheme.typography.bodyMedium)
            }
        }
        Spacer(Modifier.height(8.dp))
        Label(Strings.get(lang, "date"))
        val today = ctx.summary.today
        val yesterday = LocalDate.parse(today).minusDays(1).toString()
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = date == today, onClick = { date = today }, label = { Text(Strings.get(lang, "today")) }, modifier = Modifier.heightIn(min = 48.dp))
            FilterChip(selected = date == yesterday, onClick = { date = yesterday }, label = { Text(Strings.get(lang, "yesterday")) }, modifier = Modifier.heightIn(min = 48.dp))
            FilterChip(
                selected = date != today && date != yesterday,
                onClick = { picking = true },
                label = { Text(if (date != today && date != yesterday) date else Strings.get(lang, "pick_date")) },
                modifier = Modifier.heightIn(min = 48.dp),
            )
        }
        if (picking) {
            val state = rememberDatePickerState(
                initialSelectedDateMillis = LocalDate.parse(date).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            )
            DatePickerDialog(
                onDismissRequest = { picking = false },
                confirmButton = {
                    TextButton(onClick = {
                        state.selectedDateMillis?.let { date = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString() }
                        picking = false
                    }) { Text(Strings.get(lang, "ok")) }
                },
                dismissButton = { TextButton(onClick = { picking = false }) { Text(Strings.get(lang, "cancel")) } },
            ) { DatePicker(state = state) }
        }
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = notes,
            onValueChange = { notes = it.take(1000) },
            label = { Text(Strings.get(lang, "note")) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            enabled = !saving,
        )
        error?.let {
            Spacer(Modifier.height(12.dp))
            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive })
        }
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(
                enabled = !saving,
                colors = ButtonDefaults.buttonColors(),
                modifier = Modifier.weight(1f).heightIn(min = 52.dp),
                onClick = {
                    val normalized = normalizeAmount(amount)
                    error = when {
                        normalized == null -> null.also { amountError = true }
                        refId < 0 -> Strings.get(lang, if (kind == EntryKind.EXPENSE) "err_category" else "err_source")
                        else -> null
                    }
                    if (normalized == null || refId < 0) return@Button
                    saving = true
                    scope.launch {
                        val entry = Entry(kind, normalized, walletId, refId, date, notes, applyFee, requestId)
                        when (val r = api.save(entry)) {
                            is Result.Ok -> {
                                store.lastWalletId = walletId
                                store.setLastRefId(kind, refId)
                                // Fresh balances for the next time the form opens (it starts from this cache).
                                api.context()
                                QuickEntryWidget.refreshAll(this@QuickEntryActivity)
                                val text = buildString {
                                    append(r.value.message)
                                    if (!r.value.created) append('\n').append(Strings.get(lang, "already_saved"))
                                    append('\n').append(Strings.get(lang, "wallet_balance").format(r.value.walletBalanceText))
                                }
                                Toast.makeText(this@QuickEntryActivity, text, Toast.LENGTH_LONG).show()
                                requestId = UUID.randomUUID().toString()
                                finish()
                            }
                            is Result.Err -> {
                                saving = false
                                error = Strings.failure(lang, r.failure)
                                onFailure(r.failure)
                            }
                        }
                    }
                },
            ) {
                if (saving) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.size(8.dp))
                    Text(Strings.get(lang, "saving"))
                } else {
                    Text(Strings.get(lang, "save"))
                }
            }
            TextButton(onClick = { finish() }, enabled = !saving, modifier = Modifier.heightIn(min = 52.dp)) { Text(Strings.get(lang, "cancel")) }
        }
    }

    @Composable
    private fun Label(text: String) {
        Text(text, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(vertical = 4.dp))
    }
}
