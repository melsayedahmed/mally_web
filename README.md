# مالي — Personal Finance Management System

personal finance application for EGP. Custom software. It has no Excel dependency.

## Quick start

```bash
npm install
npm run dev          # API on :4000 + web on :5173 (Vite proxies /api)
```

Open http://localhost:5173. The database is created and migrated on first start in `apps/api/data/pfm`.

| Command | What it does |
| --- | --- |
| `npm run dev` | API (tsx watch) + web (Vite) together |
| `npm run db:migrate` | Apply pending migrations (`PFM_DATA_DIR` overrides location) |
| `npm test` | All tests (engine unit tests + API/database integration tests) |
| `npm run typecheck` / `npm run lint` | Strict TypeScript / ESLint |
| `npm run build` | Production build of API (`apps/api/dist`) and web (`apps/web/dist`) |
| `npm run build:vercel` | Vercel build: `.vercel/output` (static web app + one API function) |
| `npm run db:copy -- "<postgres url>"` | Copy the local database into a hosted PostgreSQL database (verified table by table) |
| `npm run verify` | typecheck + lint + test + build |

Every variable is described in `.env.example`. Local development needs none of them.

## Deploying to Vercel

**How it runs:**
```
Browser ──/ , /income, …──▶ Vercel static files (React app, SPA fallback to index.html)
        ──/api/*─────────▶ one Node.js function (Fastify, apps/api/src/vercel.ts)
                               └──▶ hosted PostgreSQL (DATABASE_URL)
```

The web app calls `/api` on its own origin, so no API URL is configured and no CORS is needed.

**Why a hosted database:** locally, PGlite stores data in `apps/api/data/pfm`. On Vercel the function filesystem is temporary and each instance would start empty, so data would be lost. In production the same SQL and migrations run on PostgreSQL through `DATABASE_URL`. Migrations apply automatically on the first request after a deploy, under an advisory lock.

**Steps:**
1. Create a PostgreSQL database (for example Neon or Supabase, or the Vercel Marketplace Postgres integration). Copy its connection string; use the pooled one when the provider offers it.
2. Copy your existing local data into it. Stop `npm run dev` first, then run:
   `npm run db:copy -- "postgres://…?sslmode=require"`
   - It refuses a database that already has data, unless you pass `--replace`.
3. In Vercel, import the GitHub repo. Keep the root directory as the repository root. `vercel.json` sets the install and build commands, so leave the framework preset as **Other**.
4. Under Project → Settings → Environment Variables, add `DATABASE_URL`, plus `SMTP_USER` (the sender Gmail account, e.g. `mallyfinancemanagement@gmail.com`) and `SMTP_PASS` (a Google App Password, not the Gmail password) for password-reset and notification emails. Emails are sent as "Mally System"; `RESEND_API_KEY` with `MAIL_FROM` is an alternative to SMTP. Optionally add `APP_URL` (defaults to the production domain) and `APP_TIMEZONE` (defaults to `Africa/Cairo`).
   - `CRON_SECRET` (a long random string) turns on the daily reminders and wealth snapshot.
   - For the AI assistant: `GEMINI_API_KEY`, `AI_MODEL=gemini-3.8-flash` (new keys can't use the code default `gemini-2.5-flash`) and `AI_TIMEOUT_MS=15000`, so a question with lookups fits the function's 60-second limit. Mark the key **Sensitive**. All of these are server-side; never add a `VITE_` copy, because `VITE_` variables are built into the public JavaScript.
5. Deploy. If the database already held data from before accounts existed, it now belongs to one owner account; give it credentials once:
   `DATABASE_URL="…" OWNER_PASSWORD='…' npm run account:claim-owner -- --email you@example.com`
6. Open the site and sign in, or create an account.

If a variable is missing, the API answers `503` with a clear message, and the function log names the missing variable without showing any values.

**Updating an existing deployment:** migrations run automatically on the first request after a deploy and change the production schema (for example `0035`–`0037`: transfer and expense fee columns, AI actions). They only add columns, constraints and tables, but take a backup or a database branch (Neon/Supabase) before deploying, and check one transfer, one expense and the AI assistant afterwards.

## Installable app (PWA)
The web app can be installed from the browser on Android, iOS and desktop. It then opens standalone, with the «مالي» name and icon, in Arabic RTL.

- **Manifest:** `apps/web/public/manifest.webmanifest`, with icons in `public/icons/`.
  - The icons are made from the existing `favicon.svg` artwork: 192/512 px for any shape, 192/512 px maskable, and a 180 px Apple touch icon.
- **Service worker:** `apps/web/sw/sw.js`, emitted as `dist/sw.js` with a per-build version and precache list by a plugin in `vite.config.ts`. It's registered in production only.
  - **Cached:** app code (HTML shell, hashed JS/CSS, icons) and Google Fonts. Offline, the shell opens and explains the server can't be reached.
  - **Never cached:** `/api/*`, which covers every balance, transaction, report and sign-in. API requests always go to the network, and responses are `no-store`.
  - **Updates:** pages load network-first, and each deploy gets a new worker version that replaces the old cache. Installed apps also check for updates whenever they return to the foreground.
- **Install banner:** `src/pwa/InstallPrompt.tsx`, shown on phones and tablets only.
  - **Android/Chromium:** the banner appears only after the browser fires `beforeinstallprompt`, and its button opens the browser's own install dialog.
  - **iPhone/iPad Safari:** it shows "Share → Add to Home Screen" instructions.
  - **Hidden when:** the app is already installed, or the user dismissed it in the last 30 days.

### Time & timezone
**There is one timezone for the whole system: `APP_TIMEZONE`, default `Africa/Cairo`.**

At startup the API validates it, calls `configureTimeZone()` (shared package), and sets it as the `TimeZone` of every database session. The web app fetches it from `GET /api/config` before rendering and applies the same call.

Code never passes a timezone:
- `today()` gives today's calendar date in the app timezone.
- `currentPeriod()` gives the current YEAR/MONTH.
- `appTimeZone()` gives the zone name.

| Kind | Storage | Transport | Display |
| --- | --- | --- | --- |
| Instants (created/updated at, audit `changed_at`, migrations) | `TIMESTAMPTZ`, a UTC instant | UTC ISO-8601 (`…Z`) | `formatTimestamp()` in the app timezone |
| Financial dates (transaction date, due dates, periods) | `DATE`, no time or zone | `YYYY-MM-DD` | `formatDate()`; the day never shifts |

- Month/year filters, ranges and date comparisons work on calendar dates, so they don't depend on the timezone.
- "Today" (default form dates, overdue checks, the next payday, the current month) always comes from `today()`.
- SQL calendar logic (`current_date`, `::date`) runs in the app timezone because of the session setting.
- `todayIn(zone)` exists only for tests and explicit conversions.

## Landing page and illustrated guide
`/` is the public marketing landing page (signed in or out; signed-in visitors get "Open the app"), and the app's dashboard is `/app`. Every other app page keeps its own path (`/wallets`, `/budget`…) so saved notification links, e-mail links, the widget's deep links and bookmarks keep working; `/app/<page>` forwards to `/<page>`. `/guide` and `/guide/<topic>` are the public illustrated guide. The public pages load as their own bundle.

- **Single source of truth:** `apps/web/src/features/guide/` — one topic per documented page (`topics/*.ts`): the app routes it covers, Arabic / English text (purpose, what's on screen, step-by-step tasks, rules, cautions, related topics), the source files whose changes can make it stale, and how to take its screenshot. The landing page's copy is in `apps/web/src/features/landing/content.ts` and links to topics by id.
- **Screenshots:** `npm run docs:capture` starts a throwaway API (empty local database in a temp dir, clean environment — no keys, never production) and the web dev server, seeds two invented demo accounts (Arabic and English), and saves desktop (1440×900) and phone (390×844 @2x) JPEGs in both languages to `apps/web/public/guide/shots/` (committed, served as static files). It retakes only topics whose sources changed (`--all`, `--only id,id`, `--prune`; `--data-dir` for the temp database, `--chrome <path>` if Chrome isn't installed in the default place). A page that shows an error state or throws isn't saved: the run fails and names it. `screenshots.json` records each topic's source hash and the app version.
- **Checks:** `npm run docs:check` (part of `npm run verify`) fails on a route in `App.tsx` / the settings tabs with no topic (or not listed in `UNDOCUMENTED_ROUTES` with a reason), a missing screenshot, a topic pointing at a route / source / related topic that no longer exists, text missing a language, a landing link to a missing topic — and on screenshots or text older than their page's code. The Vercel build runs it with `--deploy`: missing or broken content fails the deploy; staleness is printed as a warning.
- **Public site in a browser:** `npm run test:site` starts the same throwaway stack and checks the landing page and guide in Arabic / English, light / dark, desktop / tablet / phone (overflow, images, script errors, untranslated text), every link, the calls to action, the feature tabs and FAQ accordion (mouse and keyboard), and sign-up / sign-in / `/app` redirects.
- **When you change a page:** run `npm run docs:capture`, read the topic against the page and update its text, then `npm run docs:review -- <topic>` (records that a person confirmed it — text never updates itself). **When you add a page:** add a topic (or an `UNDOCUMENTED_ROUTES` entry with the reason), then capture.

## Architecture

```
packages/shared   @pfm/shared — no I/O; used by both API and web
  money.ts          Money (decimal.js): exact 2-dp arithmetic, half-up rounding, no floats
  dates.ts          Calendar dates as ISO strings; timezone-aware "today" (Africa/Cairo)
  period.ts         Month/Year model: periodOf / isInPeriod / periodRange (single source)
  enums.ts          Domain enums + Arabic labels (mirror DB CHECK constraints)
  engine/           Financial calculation engine (pure, deterministic)
    wallet          balance formula + movement sign rules + income/expense classification
    cashflow income expense budget settlement loan debt association gold certificate
    dashboard report
  validation/       zod schemas with Arabic messages (server-authoritative, reused by forms)
  types/            API DTOs

apps/api          Fastify + PostgreSQL (PGlite locally, hosted PostgreSQL via DATABASE_URL)
  server.ts         long-running local server · vercel.ts serverless entry · bootstrap.ts shared start-up
  db/               client (both drivers), migration runner (checksummed, locked), migrations/, copy tool
  repositories/     parameterised SQL only — no business rules
  services/         business logic: reference guards, engine calls, DB transactions
  routes/           HTTP: validate → service → { data } envelope; errors → Arabic messages

apps/web          React 19 + Vite + Tailwind v4 + TanStack Query, Arabic RTL
  components/ui     Button, fields, Modal/Drawer, ConfirmDialog, Toast, DataTable, states
  components/layout AppShell, sidebar, shared PeriodSelector
  state/period      selected month/year shared by every period-based screen
  pages/ features/  Dashboard, Wallets (implemented); other screens are placeholders
```

### Money
- Database: `NUMERIC(14,2)`. Gold weight is `NUMERIC(12,3)` grams. Rates are `NUMERIC(7,4)` percent.
- The driver is configured to return NUMERIC as exact strings and DATE as `YYYY-MM-DD`.
- API: money is always a decimal string (`"300.30"`). JSON numbers are accepted only when they are exact. `0.1 + 0.2` is rejected.
- Engine: every operation goes through `Money`. ESLint forbids `parseFloat` and `Math.round` in the domain and API layers.

### Wallet balances are derived, never stored
The `wallet_movements` view unions every wallet-affecting record as a positive magnitude. `WALLET_MOVEMENT_EFFECT` in the engine is the single place where each kind's sign is defined:

```
balance = opening + income − expenses + transfers in − transfers out
        − loans given + loan repayments received + debts received − debt repayments
        − gold purchases + gold sales − certificate purchases + certificate redemptions
```

Only `income` counts as income and only `expense` counts as expense. Transfers, loans, debts, gold and certificates move value between wallets, receivables, liabilities and assets. Association installments are booked as expenses under the system category **جمعيات**. Received certificate returns become income under **عوائد الشهادات**.

### Integrity
- Multi-record operations (transfer, loan/debt repayment, association payment) run in one DB transaction. A failure rolls the whole operation back, and this is tested with an injected failure.
- Reference guards reject missing or archived wallets, categories and sources, and dates before a wallet's opening date.
- Database CHECK, FK and UNIQUE constraints back up the service rules.
- Every table has `created_at` and `updated_at` (set by trigger). Any UPDATE or DELETE on a financial table is recorded in `audit_log` with old and new row JSON.

### Monthly logic
A record belongs to a period when `YEAR(date) = year AND MONTH(date) = month`. SQL expresses this as the equivalent index-friendly range `[periodRange.start, periodRange.endExclusive)`. The annual report groups by `EXTRACT(MONTH FROM date)`.

### Settings & master data (`/settings`)
- **Categories, wallets and income sources** share one lifecycle: `active` → `inactive` → `archived`.
  - **Inactive** items can't be used in new transactions but still count in balances and reports.
  - **Archived** items are hidden by default and can be restored.
- **Hard delete** only works for unused items. Anything referenced by a financial record returns `422 IN_USE` and can only be archived.
- **Duplicate names are rejected** after normalising: case, spacing, tashkeel/tatweel, and أ/إ/آ→ا, ى→ي, ة→ه are ignored.
  - Categories and sources must be unique among non-archived rows.
  - Wallets must be unique among all rows.
  - A unique index on `normalize_name(name)` enforces the same rules in the database.
- **System rows** (category جمعيات, source عوائد الشهادات) keep their name and stay active.
- **Category budgets:** each category has an optional `monthly_budget`. The budget for a period is the `budgets` row for that YEAR/MONTH if one exists. Otherwise it is the category's default, but only while the category is active. The engine resolves this when budgets are read (`resolveCategoryBudgets`), so a budget change applies immediately.
- **Renames are safe:** history references master data by id, so renaming changes no transaction. Renames are recorded in `audit_log`.
- **Business statuses** are defined once in `STATUS_CATALOG`:
  - Loans: لم تُرد / تم ردها
  - Debts: لسه عليا / اتسددت
  - Associations: نشطة / منتهية
  - A partial repayment keeps the record open; progress shows as the remaining amount.

### Income & expenses (`/income`, `/expenses`)
- **Wallet effect:** income increases the wallet balance and expenses decrease it.
- **Recalculated on every read:** monthly and annual totals, daily totals, source/category breakdowns, budget usage, income-plan actuals, the dashboard and the savings rate. A create, edit or delete is therefore reflected immediately.
- **Monthly total** = SUM where YEAR(date)=year AND MONTH(date)=month.
- **Daily totals** cover every day of the month; days with no transactions show 0.00.
- **Top 5 expenses** are ordered by amount. Ties go to the more recent date, then the later record.
- **Edits:** only the fields sent are changed. A newly chosen wallet, source or category must be active, but the record's existing one may have been archived since. The date can never be before the wallet's opening date.
- **Deletes** are hard deletes, and the full row is kept in `audit_log`.
- **Linked records are locked:** an expense created by an association installment, or income created by a certificate return, returns `422 LINKED_RECORD` on edit or delete.

### Wallets, transfers, loans & debts
- **Wallets (`/wallets`):**
  - Shows the balance breakdown, computed by the engine (`computeWalletBalance`) and laid out like the formula.
  - Shows a monthly statement (`buildWalletStatement`): the balance carried into the month, every movement with a running balance, and the closing balance.
  - Statement search (movement, counterpart, notes, amount) and an in / out filter only hide rows; each row keeps its running balance over every movement of the month.
  - **Wallet settings panel:** type, opening date, savings flag, the transfer-fee rule in one line (`transferFeeSummary`), notes, the recurring schedules that use the wallet (linked to their details) and an Edit button (the same form as Settings). A credit card's wallet links to its card; its name and type are locked in the form (managed on the card page, as the API already enforced). A wallet of type «بطاقة» that no credit card owns is a plain balance — the form and the panel say so and point to the credit-cards page.
  - **Reconciliation test** (`apps/api/test/wallet-reconciliation.test.ts`): one account records every movement kind (income, expenses, transfers with source- and destination-paid fees, loans, debts, gold, certificates, association payouts, a linked portfolio with a reversed deposit, a savings cloud, a card purchase and repayment, a recurring expense) plus edits and deletions; every wallet must equal an independent base-table computation, the per-kind breakdown and the monthly statements chained month to month, and another account sees none of it.
  - Only an empty wallet (balance exactly 0) can be archived (`assertWalletArchivable`), because archived wallets leave the totals. Inactive wallets keep their money and still count in "all wallets" totals (`totalWalletsBalance`). The dashboard KPI counts active wallets only, as specified.
- **Transfers (`/transfers`):**
  - A transfer is one row, which the ledger reads as transfer-out of the source and transfer-in to the destination. Total money is therefore unchanged by construction, and transfers never count as income or expense.
  - Create, edit and delete each run in a single transaction.
- **Transfer fees ("رسوم التحويل", per wallet, off by default):**
  - A wallet's fee rule applies to transfers made **from** it: method `fixed`, `percentage` (amount × % ÷ 100) or `per_unit` (fee × units, e.g. 1 per 1,000), plus an optional fixed fee added to the variable part; then **final fee = min(maximum, max(minimum, calculated))**, to piasters half-up. Per-unit fees count units in proportion (1,100 = 1.1), by every started unit (`ceiling`: 1,100 = 2) or whole units (`floor`: 1,100 = 1). Example rule 1 per 1,000, min 0.50, max 20: 100 → 0.50 · 1,000 → 1.00 · 5,000 → 5.00 · 30,000 → 20.00.
  - **Accounting:** the transfer moves exactly its amount; the fee is an **expense** under the system category **رسوم التحويل** (reused if the user already has a category of that name, otherwise created on the first fee), on the paying wallet: the source (pays amount + fee, the default) or, when configured, the destination (receives amount − fee). The transfer stores the fee charged, the payer and the rule used, and the fee expense is linked to it (`expense_transactions.transfer_id`): it can't be edited or deleted on its own, and is deleted with the transfer. All of it is one database transaction.
  - **Retries:** the form sends a `requestId` (UUID) per transfer; a repeated or concurrent request with the same id returns the first transfer and charges nothing again (unique per user).
  - **Per-transfer choice ("تطبيق رسوم التحويل", checked by default):** unchecking it makes that one transfer without the fee — zero fee, no fee expense, the wallet's saved rule untouched (`applyFee: false`; omitted = true; stored as `wallet_transfers.apply_fee`, and a DB check keeps a skipped fee at zero). The client never sends a fee: the server works it out. When the source pays a fee it must hold amount + fee (`INSUFFICIENT_FUNDS` otherwise); transfers without a fee keep allowing a balance below zero, as before.
  - **Display vs. accounting:** the expense list, its details and the wallet statement show the whole operation (2,000 + 2 = 2,002 out of the source) with its breakdown, while totals, budgets, categories, reports and the dashboard count only the fee (2) — the principal is still the user's money, in the other wallet.
  - **Fees on expenses ("تطبيق رسوم العملية"):** an expense paid from a wallet with a fee rule can carry that wallet's fee (checked by default in the Add Expense form when the wallet has one; `applyFee` on `POST/PATCH /api/expenses`, omitted = no fee, so imports, recurring expenses, card purchases, salary deductions and associations are unchanged). The expense keeps its own amount and category; the fee is its own linked expense under **رسوم التحويل** on the same wallet (`expense_transactions.fee_for_expense_id`, locked, deleted with it), so the wallet loses amount + fee and spending counts each once. The expense records `apply_fee`, `fee_amount` and `fee_rule` as charged; `request_id` makes a retried create return the same expense. Edits to the amount, wallet or choice work the fee out again with the wallet's current rule; other edits keep it.
  - **Edits:** changing the amount or the source wallet works the fee out again with the source wallet's current settings; other edits keep the recorded fee (and move its expense's date/wallet). Changing a wallet's settings never changes recorded fees; switching a transfer's fee choice works its fee out again (on: with the wallet's current rule). Imported transfers are history and carry no fee (also on the row-by-row path of a partial import).
- **Loans (`/loans`) and debts (`/debts`)** share one implementation (`settlement.service.ts`):
  - **Wallet impact** (`affectsWallet`, chosen at creation, true by default): *with* impact the principal moves the chosen wallet once (a loan pays it out, a debt brings it in); *record only* ("تسجيل فقط — بدون التأثير على المحافظ") tracks an amount whose money moved before — no wallet, no opening movement (the ledger view skips it). Repayments always move the wallet chosen for them, so a 10,000 record-only debt repaid by 2,000 lowers that wallet by 2,000 and leaves 8,000 outstanding. The choice can't change by editing (a record-only entry never gains a wallet), and existing records all keep their wallet impact.
  - A record's status is derived from its repayments: **settled** exactly when repayments equal the principal. Partial repayments keep it open.
  - **Outstanding** = SUM(remaining) over open records.
  - Editing a record or a repayment re-validates everything (principal ≥ repaid, repayment dates ≥ record date, wallet rules) and re-derives the status in the same transaction.
  - Deleting a record also deletes its repayments, which reverses every wallet effect.

### Salary planner (`/payday`, "تخطيط يوم القبض")
- **Schedule** (`salary_schedules`, one per user): once a month (any day), twice a month (any two days, with 1 & 16 / 1 & 15 / 15 & 30 presets), weekly (a weekday), every two weeks, or custom (up to 4 days a month), each payment with its own expected amount, or the month's Income Planning amount split evenly over its payments (leftover piasters on the first). Nothing is expected before the first expected date. A day a month lacks becomes its last day (31 → Apr 30, Feb 28/29); with several days at most one may be after the 28th. An optional weekend rule moves the expected date to the previous or next working day; one payment's date or amount can also be changed (e.g. a holiday) without touching the others. Without a saved schedule the original plan applies: the 1st and 16th, half the month's expected income each, association installments from the 1st.
- **Planning period:** a payment covers everything due from its expected date until the next payment's. Its plan = expected salary − salary deductions − obligations due in the period (included recurring expenses/transfers, association installments). All planned figures are estimates and never change a balance.
- **Deductions** (`salary_deductions`): fixed, % of salary (the received amount once recorded), % of net (after the payment's other deductions) or variable (entered per payment); every payment, the month's first or second payment, a day of the month every N months, or once; start/end dates; active or not. Paying one records what it is — an expense, a transfer (with its fee rule), a debt repayment — or only marks it set aside; once per due date, undone by deleting its transaction. Editing a deduction never changes what was paid.
- **Recurring transactions** are read from the recurring system (its schedule and occurrence records), never re-implemented. The user can leave any of them out of the plan. A deduction linked to a recurring transaction (one per transaction) *is* that transaction in the plan, counted once and paid through its own occurrence; an unlinked look-alike is flagged as a possible duplicate.
- **Salary received** goes through the income flow, or links an income already recorded (one income per payment, unique). A received payment can't be received again unless the user adds a further part, and an income with the same source and amount within 5 days must be linked or explicitly confirmed as another one. Deleting the income makes the payment unreceived again. Changing the schedule keeps received payments (as history) and every transaction.

### Credit cards (`/credit-cards`, `/credit-cards/:id`)
- **One card = its own record and its own ledger:** a `credit_cards` row plus a dedicated wallet of type `card` (unique per card), so every card's limit, settings, purchases, statements, payments and balance are independent by construction. No full card number, CVV or PIN is ever stored (optional last four digits only).
- **Accounting:** a purchase is an ordinary **expense** on the card's ledger (counted once in budgets, reports and the dashboard; no cash wallet is touched). A repayment is a **transfer** from a wallet to the card's ledger (the wallet goes down, the liability goes down by the same amount; never a second expense; transfer fees and request-id idempotency apply). Outstanding = what the card's ledger owes; available credit = limit − outstanding — never counted as money owned.
- **Due dates (user-configured, not the bank's official policy), one mode per card:** *purchase_days* — each purchase due N days after it (day one = the next day, or the purchase day if chosen; Oct 10 + 55 → Dec 4 / Dec 3); *statement* — cycles close on the closing day (a day the month lacks is its last day), due N days after closing or on a fixed day after it. A purchase recorded after its cycle closed is billed on the next statement.
- **History is kept:** each charge keeps the due date / statement it was given (`credit_card_charges`); statements are written once per card and closing date (`credit_card_statements`, insert-only) and nothing billed on them can be edited or deleted — whichever module recorded it (expenses, transfers, association installments, gold purchases, loans given, debt repayments and certificate purchases paid from a card; undoing an import refuses too). Fields that don't change what the card was charged (notes, names, due dates) stay editable; changing settings applies to new purchases and cycles only; the repayment mode can change only when nothing is owed.
- **Payments** are applied to the oldest due amount first; a statement is paid only when covered in full. Overpaying is refused. Purchases above the limit are refused (or allowed with a warning, per card).
- **Status:** active; temporarily disabled (no purchases, repayments still work); archived (only when nothing is owed; history kept).
- **Reminders** per card (7/3/1 days before, on the day, once after it's overdue) and utilization thresholds, deduplicated per card, due date and stage; computed in each user's own scope by the daily job and at sign-in.
- **Salary planner:** card payments appear in the salary period they fall in as projections — nothing is deducted until a repayment is recorded.

### Credit-card installments (`/credit-cards/installments`, `/credit-cards/installments/:id`)
- **Same card, same ledger (migration 0046):** a purchase paid in installments is still ONE expense on the card's ledger, so budgets, reports and the card's outstanding balance count it once. Interest and administrative fees are their own expenses (system category «فوائد ورسوم التقسيط»), kept apart. The plan (`credit_card_installment_plans`) and its lines (`credit_card_installments`: down payment, installments, an early-settlement line) decide only **when** that debt is owed; the live lines always add up to the plan's expenses.
- **Terms are the user's agreement, never assumed:** any duration 1–120 (3/6/9/12/18/24/36 as shortcuts), first due date, down payment, fees (first installment or spread), and the method:
  - *interest_free*: financed ÷ N.
  - *fixed_charge*: a known total financing charge, spread evenly.
  - *flat_rate*: financed × monthly rate × N.
  - *reducing_balance*: a fixed payment P·i / (1 − (1+i)^−N), with each month's interest on the remaining balance and the last installment clearing it.
  - **Rate basis is explicit:** monthly; nominal annual ÷ 12; or effective annual (1+EAR)^(1/12) − 1. An annual rate is never used as a monthly one.
  - **Rounding:** an amount ÷ N rounds each part down to the piastre and gives the leftover piastres one each to the last installments, so totals reconcile exactly.
  - **Preview:** the server calculates it before saving, along with the available credit before and after.
- **Billing:**
  - *purchase_days* cards: each line is its own due amount on its date, owed from one month before.
  - *statement* cards: each installment is billed on its own statement (the last closing before its target date) and is due on that statement's due date, alongside the cycle's other charges. The statement shows the installment amount, never the whole purchase.
  - The down payment follows the card's normal rule.
  - Lines not billed yet are **future installments**: part of the outstanding balance, never "due now".
- **Limit:** the purchase's **principal** uses the limit; the plan's interest and administrative fees are owed (in the schedule, the outstanding balance and every installment) but never use the limit. Example: limit 10,000, purchase 4,000 repaid as 9,000 → used 4,000, available 6,000, owed 9,000. A payment on an installment covers its interest and fees first, so only principal paid frees limit; the obligation always falls by the full payment. By default (`limit_impact = full`) the remaining principal uses the limit from the purchase date; an issuer that only counts billed installments is modelled per plan (`limit_impact = billed`: only billed principal). A plan is refused (block policy) when its principal doesn't fit, not its total repayment. One rule (`planLineLimitRelease` in `packages/shared/src/credit-cards/installments.ts`) drives the card figures, the create / preview check, the card list, the AI assistant and every report.
- **Payments:** an ordinary card repayment (a transfer from a wallet, idempotent by request id), for chosen installments, several at once, or a custom (partial) amount. Like every card payment, it is applied to the oldest due amount on the card first. A line is paid only when payments cover it, never because its date passed.
- **Changes keep history:**
  - **Edit:** description, category and notes only.
  - **Reschedule:** re-plans the remaining principal of lines not billed yet, and interest follows the new terms.
  - **Early settlement:** folds those lines into one settlement line. The interest of unbilled lines stays payable, or is waived, per the plan's agreement; accrued interest and a settlement fee are entered from the bank's quote. It can be paid at once from a wallet.
  - **Billed lines and closed statements are never rewritten.** Replaced lines are kept, and every change is an event (plus `audit_log`).
  - **Cancel** (e.g. a returned purchase) only when nothing is on a closed statement: the expenses are removed, and the plan and lines are kept as cancelled with the reason. Payments already made stay on the card.
- **Notices:** due and overdue reminders are the card's own, and their message says when installments are included. An "installment paid" notice is sent once per line (after a payment, by the daily job and at sign-in), respecting notification preferences.

### Associations (`/associations`) and budgets (`/budget`)
- **Associations:**
  - Total = installment × number of installments.
  - Paid = current installment number × installment + what was paid towards the next installment.
  - Remaining = total − paid.
  - End date = EDATE(start, n − 1).
  - Status is derived: منتهية once every installment is paid.
  - Current installment = installments paid before tracking (no expense) + installments whose recorded payments reach the installment amount. Each recorded payment is an expense under **جمعيات** of the amount actually paid; the payment and its expense are created, edited and deleted together.
  - **Partial payments:** an installment can be paid at once or in several payments (any amount above zero up to what is left of it; the form offers what is left). Until its payments reach the installment it is «مدفوع جزئياً» — shown with its paid and remaining amounts — and it counts as unpaid for the current installment, «متأخر», the status and reminders. Installments are paid in order, so only the next one can be partly paid; only the latest payment can be removed. The details show every payment grouped by installment.
  - **Wallet and concurrency:** a payment is refused when its wallet doesn't hold it (`INSUFFICIENT_FUNDS`; cards excluded, as for transfers), also when a payment is moved to another wallet. The association row is locked, then re-read, and the wallet row is locked, so simultaneous payments can neither overpay an installment nor spend the same balance twice; a database trigger also refuses payments above an installment (migration 0051, which only drops the one-payment-per-installment key — existing payments were whole installments and stay paid).
  - Each month an association contributes one whole installment as a monthly obligation (`/api/associations/obligations`, also in the dashboard and the salary plan); its paid / unpaid totals count partial payments as what was paid, and a partly paid installment plans only what is left of it.
- **Budgets:**
  - Actual = SUM(expenses of the category in YEAR/MONTH). Remaining = budget − actual.
  - Usage = actual ÷ budget; it is null when the budget is 0.
  - Status: > 100% over_budget; 80–100% near_limit; otherwise normal. Thresholds are compared on the exact ratio.
  - A category's budget is its month-specific budget if set, otherwise its default monthly budget.
  - Totals cover budgeted categories only; unbudgeted spending is reported separately.

### Gold (`/gold`)
The formulas follow the owner's workbook (transactions sheet, calculator sheet, summary); each one was checked against it in `packages/shared/test/gold-formulas.test.ts`.
- **Gold is an asset.** A purchase paid from a wallet is recorded as `gold_purchase`, never as an expense. Valuation never moves a wallet.
- **Stored inputs (a purchase):** date, weight B (grams, 3 dp, > 0), purchase cost C (total paid), F = the market gold price per gram when buying (optional), karat, optional wallet. A recorded purchase keeps these values: nothing in the calculator or today's price changes them.
- **Per purchase (`analyzeGoldPurchase`):**
  - E price of 1 gram = C ÷ B (shown to the piaster)
  - H commission per gram = E − F; G commission = (E − F) × B, from the unrounded E (exactly C − F × B); unknown (not guessed) without F
  - D sale value: see below; I profit = D − C (unrealized: nothing is sold), with its % of C
- **Calculator (حاسبة الذهب, `gold_calculator_rows`; migrations 0052, 0053):** L2 / L3 are the latest 24K «سعر الذهب اليوم» (buy / sell per gram). Each row is a weight N with commission O and cash back P per gram (exact decimals, up to 4 places; one row per weight; each account its own rows, seeded once with the owner's nine weights). Buy R = (L2 + O) × N and sell S = (L3 + P) × N are calculated, never typed: a new price recalculates every row. With L2 = 7,251.50 and L3 = 7,308.50 the nine rows give exactly the owner's table (1 g: 7,436.5 / 7,337 … 116.65 g: 853,469.725 / 854,519.575). Without a 24K price the rows have no buy or sell price.
- **Sale value D (`goldPurchaseSaleValue`):** S of the calculator row with exactly the purchase's weight (24K), rounded half-up to the piaster; otherwise the «أسعار البيع حسب الوزن» list (karat + exact weight, for weights or karats the calculator doesn't have); otherwise none. Weights match exactly (5 = 5.000; 4.999 matches nothing). The workbook formula `INDEX($R:$R, MATCH(B, $N:$N, 0))` points at the calculator's buy column; the owner's own figures (1 g → 7,337, 5 g → 36,685) are its sell column, so S is used.
- **Summary (`summarizeGoldPortfolio`), one rule for every screen:**
  - total cost L5 = Σ C; total weight L10 = Σ B; average cost per gram L11 = L5 ÷ L10 (all pieces)
  - priced value = Σ D of the pieces with a price (the workbook's L6 `SUM(IFERROR(D, 0))`)
  - **current value = priced value + the cost of the pieces without a price** — the gold page, the dashboard, the monthly report, the export and the admin totals all show this one figure (a piece without a price is never worth 0)
  - unrealized profit = Σ (D − C) and profit % = profit ÷ cost, both over the priced pieces only (the workbook's L7 = L6 − L5 and L8 = L7 ÷ L5 would count an unpriced piece as a total loss); shown as a percentage with 4 decimals (7.1616%)
  - empty: no average, no % (never a division by zero)
- **Calculator panel (`goldCalculator`, `quoteFromCalculatorRow`):** manual (price + commission / cash back) × weight, or a table row for any weight; «تسجيل شراء بهذا السعر» pre-fills a purchase with R rounded to the piaster and F = L2.
- **Admin totals** compute the same current value in SQL across accounts (`admin.service.ts`, mirrored from the engine; a test compares it with each account's own figure).
- **Wallets are optional, both ways.** A purchase asks «خصم المبلغ من محفظة؟» and a sale «إيداع صافي المتحصل في محفظة؟». With "no", no balance changes. With "yes" a wallet is required. A purchase from a wallet must fit its balance (`assertWalletCovers`; a card spends its credit line). Imports and onboarding record history without that check. The gold row is itself the wallet movement (`gold_purchase` / `gold_sale` in `wallet_movements`), so the record and its wallet effect are saved, edited and deleted together, and counted once. A `request_id` makes a retried or double-sent save record once.
- **Sales, per piece (migration 0054, `engine/gold-sales.ts`).** A sale names the purchase it comes from and sells all or part of its weight.
  - net proceeds = gross − sale fees (stored: `purchase_price` = net, `sale_fees`)
  - cost of the gold sold = the piece's cost × weight sold ÷ its weight, allocated cumulatively in date order (round(cost × grams sold so far ÷ weight)), so a piece sold in full allocates exactly its cost
  - realized profit = net proceeds − cost of the gold sold. Purchase commission and making charges are inside the piece's cost; sale fees come off once. Today's price never enters it.
  - What remains of a piece is held at its remaining cost and valued by its remaining weight (calculator / weight list, as above). The summary (current value, unrealized profit) covers only what is held; realized profit is reported separately. A fully sold piece drops out of the value.
  - Rules: no sale beyond what is left of the piece, before its purchase date, or in another karat. A piece with sales keeps its karat, can't go below its sold weight and can't be deleted. A trigger (`assert_gold_piece_sales`) and a same-account foreign key enforce these in the database too.
  - A sale recorded before 0054 has no piece: it is listed, still moves its wallet as before, and its realized profit is "unavailable" (never estimated).
- **Profit and loss report (`/gold/report`, `GET /api/gold/report`):** purchases and sales filtered by date range, type, karat and wallet (or "no wallet"), with totals per day, month or year. The gold held now and all realized profit are shown alongside and are not filtered. The export adds a «مبيعات الذهب» table; the purchases table (also the import format) is unchanged.

### EGX stock portfolios (`/investments`, `/investments/:id`)
- **Stand-alone by default.** Capital, purchases, sales, prices, dividends, gains and losses live inside the portfolio. Nothing creates a wallet movement, income or expense.
- **Linked mode is explicit.** A portfolio switched to "مرتبطة بمحفظة" (with a confirmation) lets a capital deposit name a wallet (`investment_funding`, money out) or a withdrawal name one (`investment_return`, money in). The form shows the wallet's balance before and after and asks for a second confirmation. A request id makes a retry record once. Card wallets cannot fund investments. A portfolio with wallet-linked history cannot be deleted; reverse those entries or archive it.
- **Transactions:** deposit, withdrawal, buy, sell, dividend, fee and tax, with date, optional time, quantity and price (4 dp), fees and taxes.
  - gross = quantity × price, rounded half-up to piasters.
  - net = gross + fees + taxes for a buy; gross − fees − taxes for a sale or dividend.
  - The database checks both rules.
- **Corrections:** transactions are never edited or deleted. "عكس" keeps the original with its reason and ignores it. "تصحيح" reverses it and records the corrected entry pointing at it, in one step. Both are in `audit_log`.
- **Engine (`packages/shared/src/investments/engine.ts`):** weighted average cost. A buy adds gross + fees + taxes to the cost basis. A sale disposes of basis × sold ÷ held (the whole basis when the position closes, so no residue) and realizes net proceeds − disposed basis.
- **Rules:** selling more than held at that date, or ending a day with negative portfolio cash, is refused. "تمويل الشراء برأس مال جديد" records the needed deposit visibly first.
- **Valuation, one method per portfolio, never mixed:**
  - **holdings:** value = cash + Σ quantity × latest price. A position without a price counts at cost and is flagged.
  - **manual:** value = the latest recorded valuation + capital deposited − withdrawn after it. E.g. start with 50,000, later record 70,000, and no buy or sell is invented.
- **Figures:** contributions, withdrawals, net invested, realized, unrealized (holdings mode), net dividends, fees and taxes. Total return = value − net invested; return % = total return ÷ contributions (simple, not annualised).
- **Performance chart:** points only on dates something was recorded. Prices carry forward; nothing is interpolated.
- **Prices are manual first-class data:** one per holding and date, with an optional note; edits are kept in `audit_log`. Each holding chooses its source:
  - "manual": the latest manual price. Provider quotes are shown for reference only and never overwrite it.
  - "provider": the latest provider quote, falling back to the manual price until one exists.
  - Every price shows its source, date and type. A provider quote older than 4 days, or a manual price older than 30, is flagged as stale.
- **Market data (`apps/api/src/market-data/`):** a provider-neutral interface (symbol list, latest quote, history). It includes an EODHD end-of-day adapter that has been tested only against mocked responses.
  - **Gating:** a provider is used only with `MARKET_DATA_PROVIDER`, `MARKET_DATA_API_KEY` **and** `MARKET_DATA_LICENSE_CONFIRMED=true` (the operator confirms written permission to show the prices to this app's users). Without the confirmation it is "pending license" and never called.
  - **Refresh:** the daily cron refreshes the symbol list weekly and quotes daily, only for symbols some holding values with the provider. It uses retries with backoff and never logs the key. A failure keeps the last valid quote and is recorded in `market_data_runs`. Invalid or missing prices are never stored as zero.
  - **Read-only for the app:** the app role can only read market tables, and prices never change transactions, holdings or wallets.
- **Assistant:** the AI snapshot includes the user's own active portfolios with every price's date and source. The assistant is told never to call a price live, invent quotes or promise returns. It has no investment write actions.

#### Layout (`/investments`, `/investments/:id`)
- **Combined page:** the summary across active portfolios, quick actions (buy, sell, dividend, price, capital — with several portfolios you pick one first; each opens the form on that portfolio via `?action=…`; plus links to clouds, corporate actions, goals and the realized report), **«من أين يأتي العائد؟»** (realized = from sales, final · unrealized = on paper · dividends = cash received · savings clouds kept apart with their estimated return labelled as an assumption — never added to the portfolios' value or return), time-weighted performance by period (`GET /api/investments/dashboard`), the portfolios table and recent activity. No figure is recomputed in the browser.
- **Portfolio page:** summary, the full holdings table (search, sort, gain / loss / closed filters, mobile list), allocation, then the sections in three groups — **النشاط** (transactions, dividends, corporate actions, clouds), **التحليل والمتابعة** (performance and risk, alerts, rebalancing, what-if, journal, news) and **الأسعار والإعدادات** (prices / valuations, settings). Every section keeps its `?tab=` link (`features/investments/tabs.ts`).
- **Change history («سجل التعديلات»):** from a transaction's menu (also for deleted ones) and from each manual price and valuation — the audit log's changes, newest first, old → new per field (`GET /api/investments/{transactions|prices|valuations}/:id/history`, Row Level Security scoped).

#### Investment insights (portfolio tabs, `?tab=…`) and the dashboard widget
- **Dividends (`التوزيعات`):** records per stock — expected (your estimate), announced, confirmed, received — with per share × eligible shares, fees, withheld tax and net. Only *received* is money: confirming receipt records exactly one dividend transaction (or links an existing one with the same amounts), so income and cash are never counted twice. Expected/announced/confirmed never touch any balance. The same dividend (stock, payment date, per share) is refused twice; eligible shares cannot exceed the shares held the day before the ex-date. Undoing a receipt reverses its transaction (kept with the reason). Totals by stock, month and year reconcile with the portfolio's dividend figure.
- **Dividend reinvestment (in the dividends tab):** hypothetical — each received dividend buys shares (whole shares by default) at the recorded price of its payment date (at most 7 days old, else it stays cash); the extra shares earn the same net dividend per share. Compared with keeping the dividends as cash; no fees assumed; nothing is recorded.
- **Decision journal (`سجل القرارات`):** optional notes (thesis, your own price target and horizon, risks, assumptions, follow-up, outcome, lessons, tags) linked to a stock and/or transaction of the same portfolio; search and filters by stock, type, tag, transaction and date; review-date reminders. Never shown as advice or a forecast.
- **Performance and risk (`الأداء والمخاطر`):** time-weighted returns for 1m/3m/6m/YTD/1y/all and a custom range — r = (value + withdrawn) ÷ (previous value + added) − 1 per recorded step, so capital moves are not returns. The benchmark (EGX 30, a price index, EGP) is measured between its closes on or just before the same two dates and shown only when a licensed provider supplies it. Volatility (sample st. dev. × √252) needs at least 20 steps no more than 4 days apart; maximum drawdown (with peak, trough and recovery dates) uses the time-weighted index; per-stock risk; monthly returns; coverage and manual-price disclosures. No sector data exists, so there is no sector breakdown.
- **What-if (`ماذا لو؟`):** hypothetical price changes (all stocks and/or per stock, % or price) previewed against the current value, P/L and weights; scenarios can be saved and compared. Only the scenario inputs are stored.
- **Rebalancing (`إعادة التوازن`):** target % per stock and for cash (or "the rest is cash"); current vs. target in points and EGP; estimated whole-share trades at current prices, sells capped at the shares held, cash after and any shortfall. Estimates only — nothing is executed; no fees (no fee rules are recorded).
- **News (`الأخبار`):** headlines (source, time, original link, related stock) for verified tickers, from a licensed source only (`MARKET_NEWS_LICENSE_CONFIRMED=true` in addition to the price agreement); de-duplicated by link; articles without a headline, link or valid time are dropped; never summarised. The EODHD news mapping is written from its documented format and tested only against mocks.
- **Benchmark setup:** `MARKET_DATA_BENCHMARKS=EGX30=<provider symbol>` (check the exact index symbol with your provider). Closes are refreshed by the daily job into `market_benchmark_closes`.
- **Dashboard:** a stock-market card inside «الجمعيات والاستثمارات» shows the same totals as `GET /api/investments` (one calculation), the largest holdings with price date/source, received dividends (YTD / 12 months / all), combined time-weighted performance, and indices and headlines when available. Stock values are still not part of the dashboard's «الاستثمارات» / net-worth KPIs (gold + certificates), as before.
#### Goals, realized profit / loss and concentration (`/investments/goals`, `/investments/realized`, each portfolio)
- **Goals (`الأهداف`):** each type has its own measure — *portfolio value* (one portfolio's value, as on its page), *combined value* (selected portfolios, or every active one; a portfolio without a value yet is left out and said so), *realized profit* (net result of sales since an optional start date: net proceeds − weighted-average cost of the shares sold; no dividends, no unrealized gains), *dividend income* (dividends actually received, net, as a monthly average of the last 12 months, the last 12 months, this calendar year or since a start date). Each card shows current, target, remaining, % and a progress bar, the target date and time left, and any data caveat (unpriced holdings at cost, stale prices). A goal is *completed* while it is reached and returns to *active* if the figure falls; **lock** confirms a reached goal as achieved (with the amount then); changing what a locked goal measures unlocks it. Archive / restore / delete. Goals never record a transaction or move money.
- **Realized profit / loss (`الأرباح المحققة`):** one row per completed sale from the engine's replay (reversed sales drop out, corrected ones appear corrected; originals stay in the history): quantity, price, gross, cost of the shares sold, fees and taxes, net result and return on cost. Totals of profits, losses, net, fees and taxes; by portfolio, stock, month and year. Filters (portfolio, stock, period or custom dates, profits / losses) live in the URL; `GET /api/investments/realized/export.csv` with the same filters exports exactly those rows and their totals. Received dividends are shown separately.
- **Concentration (portfolio page, «التوزيع والتركّز»):** each holding's share of priced holdings + portfolio cash (unpriced holdings are left out and disclosed with their cost; stale prices are flagged; the share of value without a reliable current price is shown). Sector concentration uses the sector you enter per stock (optional, never inferred). Overview: largest holding, largest sector, top five, active warnings. Thresholds per portfolio (defaults 25% warning / 40% high for a stock, 50% for a sector; `PUT /api/investments/portfolios/:id/concentration-settings`).
- **Concentration alerts:** one per portfolio and stock / sector over a threshold, checked when the portfolio is opened and by the daily job for provider-priced portfolios. A new alert posts one in-app notification (respecting the financial notifications preference); refreshing never repeats it. "تم الاطلاع" acknowledges it; it reopens only on a higher level or a rise of 5 points or more since then, and ends when the share falls back under the threshold (reactivated, and notified, if it crosses again). Informational only — not advice and no automatic trading.
#### Corporate actions (`/investments/actions`, portfolio tab «الإجراءات المؤسسية»)
- **What is supported:** cash dividends (the dividend records: expected, announced, eligible «مستحق», paid «مدفوع», cancelled), bonus shares, splits and reverse splits, rights issues, spin-offs / in-kind distributions. One history with filters (portfolio, stock, type, status group, dates), a detail view (terms, calculation, before / after holdings, cash impact, audit trail) and a form with a preview computed by the server before saving.
- **Inputs, not assumptions:** ratios (exact, up to 6 decimals), announcement / ex / record / effective dates, eligible shares, fraction treatment, cash in lieu, subscription price and window, cost allocation, source reference and verification are what you enter from the company's disclosure (or, later, a verified provider: `source`, `verification`). No EGX, tax or broker rule is hard-coded; nothing is fetched automatically today.
- **Eligibility:** the holding at the end of the day before the ex-date (else the record date, else the day before the effective date), from the full history including earlier corporate actions; more than that is refused.
- **Accounting (engine replay, exact decimals):**
  - Actions apply at the start of their effective date, before that day's trades; announced actions do not change anything until applied.
  - *Bonus shares:* `eligible × new ÷ base` shares added; total cost basis unchanged (average cost falls); no income, gain or cash.
  - *Split / reverse split:* every `base` shares become `new` shares; cost basis unchanged; average cost moves inversely.
  - *Fractions:* rounded down (not delivered, no cash, no loss recognised), cash in lieu (treated as a sale of the fraction: cash in, its share of the cost disposed, the difference realized and listed in the realized report), or kept (up to 4 decimals).
  - *Prices:* a price recorded before a split / bonus is multiplied by the action's factor (split `base ÷ new`, bonus `base ÷ (base + new)`) for valuation, history charts and risk only; stored prices never change — so share-count changes create no artificial profit or loss.
  - *Rights:* the entitlement (`eligible × new ÷ base`, fractions rounded down or kept) is a record only. Exercising it is a buy transaction at the subscription price (+ fees and taxes in the cost basis, cash out of the portfolio, optionally funded with a same-day capital deposit), recorded only when you confirm; partial subscription, undo (the purchase is reversed and kept) and expiry after the window are supported.
  - *Spin-off / in-kind:* the distributed shares are added to a separate holding in the same portfolio; the share of the parent's cost you confirm moves to it. Until then both costs are *pending*: no unrealized result is stated for them, their sales are marked provisional, and the portfolio counts them in `pendingCostHoldings`.
  - *Cash dividends:* gross = eligible shares × per share; net = gross − fees − withheld tax; only a paid dividend is cash and income (one transaction); cancelled records are kept and never counted.
- **Safeguards:** every change replays the whole history in one database transaction with the portfolio locked and is refused if it would break it (e.g. cancelling bonus shares that were later sold). Status changes are atomic; `requestId` makes retries return the first result; one live action per stock, type and date. Every change is kept in `audit_log`. Nothing touches a personal wallet; moving money to a wallet stays an explicit withdrawal of a linked portfolio.

#### Editing investment records
Everything you enter can be changed after the fact; what is computed (holdings, cost basis, cash, profit / loss, returns, goal progress) is never edited by hand — it follows from the corrected records.
- **Portfolio:** name and description, funding mode (stand-alone / linked, explicit confirmation), valuation mode, concentration thresholds, archive / reactivate, delete (refused while wallet-linked movements exist). The currency is fixed (EGP) for EGX stocks.
- **Capital (Settings tab → «رأس المال»):** the initial capital is the opening deposit; editing it (or any later deposit / withdrawal) is a *correction*: the original is reversed and kept with the reason and the corrected one recorded in one database transaction. Portfolio cash changes by the difference only; a wallet-funded amount returns the old debit and takes the new amount (shown before you confirm). An amount that would make cash negative on any date is refused.
- **Transactions (buy, sell, dividend, fees, taxes):** a correction as above — the whole history is replayed, so later quantities, average cost, realized and unrealized profit and returns follow; a change that would oversell later is refused and nothing is written. A note alone is edited in place (`PUT /api/investments/transactions/:id/notes`; the database role may change only that column of a transaction, migration 0043). Delete = reverse (kept with the reason). Correcting a purchase never adds another «new capital» deposit; a funding deposit is corrected on its own.
- **Stocks:** name, symbol, verified security, price source and your sector; an unused stock can be deleted (one with transactions, dividends, corporate actions or journal notes cannot).
- **Manual prices and valuations:** value, date and note are edited in place (`PUT /api/investments/prices/:id`, `PUT /api/investments/valuations/:id`); another record on the same date is refused; delete is allowed; previous values stay in the change history. Transactions, quantities and cost never change.
- **Corporate actions:** an announced action is edited freely. An *applied* bonus / split / spin-off is edited in one step: the history is replayed with the new terms and the edit is refused if later records would break (e.g. sold bonus shares). An *exercised* rights issue keeps the terms its subscription was recorded on (undo the subscription to change them); source, verification and notes stay editable. Cancelled actions are kept as they were.
- **Dividends:** pending records are edited directly. A *received* one is corrected (`POST /api/investments/dividends/:id/correct`): changed money, payment date, per-share or eligible shares reverse its dividend transaction (a reason is required) and record the corrected one, linked to the same record — counted once; source, verification and notes change on the record only.
- **Goals, alerts, journal, scenarios, rebalancing targets:** full create / edit / delete (goals also archive and lock).
- **Ownership:** every edit runs in the signed-in user's Row Level Security scope; another account's ids are not found (404).

#### Savings clouds (`/investments/clouds`, portfolio tab «السحابات»)
Named balances inside a portfolio that grow at the annual return **the user sets** (no provider rate is copied or assumed).
- **Rate:** the percentage is an annual effective rate (APY). `dailyRate = (1 + APY/100)^(1/365) − 1`; an amount held `d` days grows to `principal × (1 + dailyRate)^d`. Computed with decimal.js at 60 significant digits (no floating point); balances are carried unrounded and rounded half-up to piasters only when shown. Nothing derived is stored.
- **Day convention:** a day's deposits / withdrawals apply first, then the day earns on its closing balance at the rate in effect that day. Money earns from the day it is deposited and stops the day it is withdrawn; only completed days accrue (each date once — no duplicate accrual). Leap years have 366 accrual days.
- **Estimates:** daily, 30-day, the calendar month of today (its real number of days), the end-of-month balance and one year — all on the current balance with no new cash flows.
- **Rate changes** apply from today (or a later date) only; earlier days keep their rate, so recorded history is never rewritten. A second change the same day replaces that day's rate; the old value stays in `audit_log`.
- **Return modes:** *simulated* (default) — the app adds the estimated return to the balance, always labelled as a projection, not money received; *recorded* — the user records the return actually credited (one per day, never on top of a simulation). Withdrawals can never exceed the balance of their day (checked by replaying the whole history).
- **Modes:** daily / flexible and monthly change the presentation only (monthly shows the end-of-month projection, an optional monthly target and planned withdrawal date — a reminder, not a restriction). No fees, lock-ins or payout rules are assumed.
- **Money:** stand-alone by default — creating a cloud or moving money in it touches no wallet. In a linked portfolio a deposit / withdrawal may name a wallet explicitly; it is a **transfer**: the wallet's balance falls by the deposit (rises by a withdrawal) once, through `wallet_movements` (`cloud_funding` / `cloud_return`), and the money is counted once — in the cloud. A deposit from a wallet is refused when the wallet doesn't hold it (its current balance; several clouds share one wallet's money; the wallet row is locked during the check, so concurrent submissions can't both spend it). The same rule applies to a linked portfolio's capital deposit and to a subscription payment funded from a wallet. Clouds are kept out of the portfolio's stock value and return (no double counting) and summed on their own. Transactions are reversed with a reason, never edited; archive needs an empty cloud; delete is refused while wallet-linked moves stand (also for deleting the portfolio).

#### IPOs, subscriptions and rights issues (`/investments/subscriptions`)
- **What it is:** a record of your own subscription process — opportunities, eligibility, applications, payments, allocation results, refunds, delivered shares and rights positions. Nothing is sent to a broker or the exchange; no money moves until you record it. Tabs: overview (actual vs pending), opportunities, my applications, allocation results, rights, payments & refunds, history; a page per offering and per application. Types: IPO, follow-on, rights issue (capital increase), other.
- **Where offerings come from (never invented):** the official offering calendar an admin publishes from the issuer's / exchange's announcement (`market_offerings`: source link or name and the date it was checked are required) — following one makes your own copy, *official* while unchanged; if the admin later corrects it you see the change and may take it (your applications keep their price). Or an offering you enter yourself: *unverified* until you confirm it from the announcement. Empty terms stay empty («غير محدد»); dates, prices, limits, ratio, rounding, excess and rights trading are inputs.
- **Eligibility (rights):** the shares you held at the end of the entitlement date (the day before the ex-date, else the record date) from your full history — never today's holding. Before that date, or without the ratio / dates, it is *unverified*. Theoretical entitlement = held × ratio, fractions per the terms (rounded down unless the terms say they count; an unstated rule is shown as an assumption), cut to the quantity multiple, compared with the minimum; max amount = entitled × price. You record it as *theoretical* (exactly your recorded holding) or *confirmed* (your broker's number — never more than your records hold at that date); the calculation basis is stored with it.
- **Applications:** draft → submitted (when you say you submitted it) → completed / rejected / cancelled. Payment, allocation and refund status are derived from what is recorded, separately. The offering's limits (minimum, maximum, multiple, minimum amount) and window are checked; a rights application names your entitlement — its rights count as exercised from submission (released if it is cancelled or rejected); excess shares only if the terms allow them.
- **Accounting (engine replay, exact decimals):**
  - *Payment* (recorded when confirmed): portfolio cash → money **held for that application**. Held money is part of the portfolio's value (so paying is not a loss), shown on its own — never cash available, never market value, never an investment. From a wallet (linked portfolios only) it is a deposit from that wallet first; or new capital (a stand-alone deposit). A bank / broker reference is accepted once per application; `requestId` makes retries return the first result; more than the required funding (or the actual cost, if higher) is refused.
  - *Allocation result:* quantity, charged price, actual fees and taxes, reference; several results per application; the result is then marked final (zero allocation included). Only then are unallocated quantity and the refund due stated: **refund due = held − cost of allocated shares not delivered yet** (not unallocated × price).
  - *Delivered shares:* a purchase at the charged price + actual fees and taxes (= cost basis) **paid from the held money**, linked once (unique link, row lock, request id); a new holding is created by name / symbol if needed. A purchase already in your records near that date with the same quantity or price stops it as a likely duplicate unless you confirm.
  - *Refund* (recorded when received): held → portfolio cash (or on to a wallet: a linked withdrawal). *Charges the issuer kept:* a cost paid from the held money. An expected refund is never cash.
  - *Completion* requires the final result, every allocation delivered and nothing left held — the records reconcile. Payments, refunds and deliveries are undone by reversal (kept with the reason; the wallet move recorded with them is reversed too); a reversal that would leave held money below zero is refused.
- **Rights positions:** entitlement + official adjustments − exercised (a purchase recorded on the corporate action, or an application) − sold − expired = remaining, never below zero (checked under a lock, so the same rights can't be used twice — also concurrently). A *sale* (only if the terms don't forbid trading, within the trading window) is a `rights_sale`: cash in, realized in full on the stock (rights carry no cost) and listed in the realized report. What is left can *expire* once after the subscription and trading periods. Movements are voided, never deleted.
- **History:** an application can be recorded as *historical* (its real dates, outside the current window). If its shares are already in your records as a purchase, link that purchase to the allocation instead — no new shares, no new cash (only for an application with no payment recorded here). Possible matches (same holding or the subscription price since the application date) are listed for reconciliation; nothing is created automatically.
- **Analytics:** applications, requested, paid, refunds received, kept charges, allocated / delivered / unallocated shares and their cost (actual) apart from held money, refunds pending, payments still due and shares not delivered (pending); by status, by rights movement; filters by company, type, status, market and dates; unverified records counted.
- **Points:** following an offering, reviewing an official announcement, recording a rights entitlement and an eligibility check, a submitted application (one per offering), a final allocation result, a completed (reconciled) application and its written review; one achievement for the full cycle — never for amounts, drafts or unconfirmed results.
- **Not available:** no broker or exchange integration (nothing is submitted, paid or traded by the app); no official data feed (the calendar is entered by an admin); buying rights in the market is not modelled; English (LTR) is not available — the app is Arabic only.

#### Tasks, challenges and points (`/investments/rewards`, dashboard stock widget)
- **One points system:** stock-market rewards are points of the app's global system (the same ledger, total, level and history as every other reward — `/progress`); the stock page shows the part earned in the stock market and the global total. There is no separate stock balance.
- **What earns points:** learning, analysis, record-keeping and regular reviews — never money (amounts invested, trading volume, profit or loss). 32 tasks in six groups (portfolio, analysis, dividends, market, subscriptions, records), 10 challenges (8 lifetime; a weekly review — Saturday to Friday — and a monthly review, in the app's timezone, Africa/Cairo) and 15 achievements. The catalog is `packages/shared/src/investments/stock-rewards.ts`; the **points** are global rules `stock_<id>` in `xp_rules` (with every other reward; admins tune them there), never in code or from a client.
- **Evidence the server verifies:**
  - *Records* with their own creation time: trades (reversed ones excluded), journal entries with at least 20 characters in a text field (copies excluded), saved what-if scenarios (empty or repeated excluded), rebalancing targets, price alerts, manual prices, goals and corporate actions (cancelled excluded). These count **retroactively**: history before the feature is recognised with the record's own date. A decision review's date is the entry's last update ("approximately", shown as such), because when the outcome was added isn't stored.
  - *Interactions*: when the API serves an analysis **with real data** (holdings, realized P/L, allocation, performance, risk, volatility / drawdown, benchmark, rebalancing, a price chart, dividend history, reinvestment, indices, news, a corporate action) it records one row per kind, reference and day in `stock_interactions`. A cash-only or empty analysis is not an interaction. These exist only from launch on — past views were never stored and are not invented. Benchmark and indices tasks need a licensed price provider, news a licensed news source; otherwise they show as unavailable.
  - Not offered because the app has no such feature or can't verify it: comparing stocks side by side, opening an external news article.
- **Ledger and once-only:** every award is a row of the global ledger `xp_transactions` (action `stock_<rule>`, dedupe key `stock:<award key>` — the task / achievement id, or the challenge id and its week / month — unique per user), with when the activity happened (`occurredAt`) apart from when it was written, and how the date is known. Awards are written only by `award_stock_points()`, which takes a rule name, never an amount, acts only for the signed-in user and takes the same per-user lock as every other award, so repeated reads, retries and concurrent evaluations award nothing twice. Recognition of activity from before the stock rewards launched counts toward the total and the level, not toward the current month's league. The stock page reads its part through the view `stock_points_awards`. The app role can read its own rows only — no insert, update or delete on the ledger, interactions or rules; there is no endpoint that accepts points. Points never touch balances, holdings, returns or reports.
- **Unification (migration 0050):** no global rule had ever covered a stock activity, so nothing was counted twice. Each award of the previous stock ledger was copied once into `xp_transactions` (its own date, source row id in metadata; unique dedupe key, so it can't be copied twice) and its points added to the global total once; monthly leagues were not rewritten. The run's counts are in `job_runs` (`points_unification`, visible in the admin «النظام» page). `stock_points_ledger` and `stock_point_rules` are kept unchanged as the record of the previous system; nothing reads or writes them any more.
- **Evaluation:** `GET /api/investments/rewards` (and the dashboard's `/rewards/summary`) evaluates the user's evidence and awards anything due before answering, so each account's history is recognised the first time it opens either. `GET /api/investments/rewards/history` pages the ledger.
- **Backfill for every account (optional, safe to repeat):** `npm run rewards:backfill -w @pfm/api -- --dry-run` prints what would be awarded (counts only, writes nothing); without `--dry-run` it writes the awards. Each account is its own transaction; a re-run or a run after an interruption awards only what is missing. It reads the database from the environment you set (`DATABASE_URL`, or `PFM_DATA_DIR` locally) — it does not load `.env`, so a local run can't reach production by accident — and refuses to run before migration 0048.

### Admin: stock exchange (`/admin/market`)
Global reference data only, for accounts with role admin (checked by the API on every request).
- **Stock market activity (overview):** counts across all accounts only — accounts with active portfolios, portfolios (active / archived / linked to wallets), active savings clouds, calendar and user-entered offerings (unverified), applications by status, awaiting a result and with a refund not yet recorded, rights positions, and stock points in the unified ledger. Never an account, a name, a holding or an amount.
- **Overview:** exchanges, active securities by source (provider / admin), provider state, name and declared data type (no keys ever), last successful sync per kind, recent sync errors, and missing or stale data as **counts** (securities priced by the provider without a quote or with a quote older than 4 days, securities without an Arabic name). No user, portfolio or quantity appears.
- **Exchanges:** code (fixed after creation), Arabic / English name, country, currency, time zone, trading days and session hours (entered by an admin; never assumed — EGX is seeded with name, currency and time zone only), archive (refused while active securities are listed) and restore.
- **Securities:** search, filters (exchange, status, source, missing Arabic name), sorting and pagination; admins can add securities (provider `manual`, shown to users in the stock search and priced manually only), correct names of provider-listed ones (kept through later syncs; their symbol, ISIN and currency stay the provider's), and archive / restore (an admin archive survives syncs). A symbol in use by holdings cannot change; holdings keep their own copy of the name and symbol, so no user record changes.
- **Offering calendar (IPOs, offerings, rights issues):** entered from the official announcement only — the link or source name and the date it was checked are required; phase (allocation announced, listed, cancelled with the reason) and archive / publish. Users see published entries as opportunities and follow their own copy; edits never rewrite a user's copy or application. Follower counts only.
- **Sync:** «مزامنة الآن» only while a configured and licence-confirmed provider is active (at most once a minute); the daily job can be paused and the symbol-list interval set (`market_settings`). Manual prices are never overwritten: each holding's price source is the user's choice.
- **Audit:** every admin change is recorded in the security log (`admin_market_change`: who, what — no secrets).
- **Setup:** a provider is enabled only on the server (`MARKET_DATA_PROVIDER`, `MARKET_DATA_API_KEY`, then `MARKET_DATA_LICENSE_CONFIRMED=true` after verifying EGX coverage, display rights and commercial use).

### Bank certificates (`/certificates`)
- **Inputs:** number, principal, annual rate %, maturity date, duration (years), payout frequency (monthly, quarterly, semi-annual, annual or at maturity; quarterly by default), optional bank and funding wallet.
- **Derived:**
  - issue date = EDATE(maturity, −12 × years); a DB check keeps `start_date` equal to it
  - months per payout = 1 / 3 / 6 / 12, or the whole term when paid at maturity
  - return per payout = principal × rate × months per payout ÷ 12 (exact; scheduled payments are in piasters with the rounding carried forward)
  - total return = principal × rate × years, whatever the frequency
  - total received = total return + principal
  - days remaining = maturity − `today()`
  - status: ≤0 مستحقة, ≤90 قريبة الاستحقاق, otherwise نشطة
- **Return dates:** counted back from maturity in steps of the payout months, EDATE(maturity, −step × k), so the last return is always on the maturity date (a 29 Feb maturity stays on the 29th in leap years). Quarterly returns fall in the issue month, +3, +6 and +9; an at-maturity certificate has one return, on maturity. The frequency cannot change once a return has been received.
- **Rate types** (`rate_type`, fixed by default; every certificate created before rate types is fixed with unchanged figures):
  - **fixed:** one rate for the whole term (the formulas above).
  - **variable:** the rate at issue, then changes recorded as the bank announces them (`POST /api/certificates/:id/rate-changes` with `effectiveDate`, `ratePercent`; `DELETE …/rate-changes/:changeId`).
  - **floating:** reference rate (e.g. the Central Bank's) + a fixed margin, which may be negative; the rate is their sum (a DB check keeps it so). Changes record the new `referenceRatePercent` and the margin is added.
  - **declining:** year 1 is the annual rate and `decliningRates` are years 2 … N, each lower than the one before; each applies from its anniversary (counted back from maturity). They are terms, edited with the certificate.
  - **Accrual with changing rates:** the term is split into monthly periods counted back from maturity; each month earns principal × (rate in effect on its first day) ÷ 1200, so a change applies from the first month starting on or after its effective date. A payout is the sum of its months, rounded cumulatively to piasters like fixed payments. Expected returns after the last known change assume that rate continues. With no change the fixed calculation is used unchanged.
  - **History is kept:** recording or removing a change re-prices only returns not yet received, and is refused if it would alter a received one. Rate type, margin and declining years lock once a return is received, like the other terms. Per-payout and one-year returns are shown at the current rate; totals cover the whole term; the average rate over the term is shown for non-fixed certificates.
- **Receiving a return** records the actual amount and its difference, and creates income under **عائد شهادات** in the same transaction. Undoing it removes the income.
- **Principal:** funding and redemption move it between wallets as an asset (never income or expense).
- **Destinations:** a certificate may name its interest wallet ("محفظة استلام العائد", `returnWalletId`) and its maturity wallet (`maturityWalletId`; the form can use the same one). Each return not yet received carries its planned destination (`destinationWalletId`); receiving defaults to it (the user may pick another wallet at receipt). Nothing is credited until the user confirms receipt — expected returns stay projections. Changing the interest wallet moves the unreceived returns due on or after `destinationEffectiveDate` (today by default); earlier unreceived returns keep theirs, and received returns and their income never change. All destination wallets are checked against the user's own (RLS + same-user foreign keys).
- **Maturity payout** (`POST /api/certificates/:id/redeem`): the principal goes to the chosen wallet (default the maturity wallet) as an asset; `finalReturn` also receives the last scheduled return in the same transaction (refused if it was already received, so it is never counted twice); `otherProceeds` records extra maturity income (e.g. a bonus) under **عائد شهادات**, linked to the certificate. Undoing the redemption removes the principal and the other proceeds; a received final return stays (undo it on its own).

### Dashboard (`/`, `GET /api/dashboard/overview?year&month`)
- **Composition only:** the figures come from the owning services (expenses, budgets, wallets, loans/debts, associations, gold, certificates), and `buildDashboardOverview` combines them.
- **Monthly sections** (follow the selected month/year): income, expenses, net, savings and rate (`-` when income is 0), deficit, comparison with the previous month (direction and favourability), top 5 expenses, budget alerts, and a Saturday-first daily calendar placed on real weekdays.
- **Position KPIs** (current, not monthly): active wallet balances and the top wallet, outstanding loans/debts, remaining in active associations, and the investments (gold, certificates).

### Reports & current month
- **Monthly report** (`/reports/monthly`, `GET /api/reports/monthly?year&month`): built from the dashboard overview, so its totals always equal the dashboard's. Adds liquidity (wallets − debts), investment value (gold + held certificates + stock portfolios + savings clouds) and net financial position (wallets + loans + investments − debts).
- **Stock market in the investments:** the dashboard's «الاستثمارات» card, its net position and the export's financial position include the stock market **once**, with the stock page's own figures (`overviewWith`): each active portfolio's value = its cash + money held for subscriptions + holdings at the latest recorded price (unpriced ones at cost, reported); a manually valued portfolio without a valuation is left out and reported. Savings clouds count their actual balance (deposits − withdrawals + recorded returns); a simulated return is an estimate, shown apart and never added. Money moved from a wallet into a portfolio or a cloud lowers the wallet by what it raises the investments: net worth doesn't change. Unrealized profit is value, never income. The price basis (latest price date, unpriced / stale holdings) is stated on the card.
  - CSV/Excel export: `GET /api/reports/monthly/export.csv?year&month` (UTF-8 BOM; cells that a spreadsheet would run as formulas are prefixed with `'`).
  - PDF: the browser's print dialog.
- **Annual summary** (`/reports/annual`): 12 months of income, expenses and net from the same monthly totals, with year totals and a chart.
- **Current month** (`/current-month`): income and expense lists locked to the selected month and filtered in the database.

### Accounts and data isolation
Anyone can register; each account is a private workspace.
- **Accounts:** `/register`, `/login`, `/forgot-password`, `/reset-password`, and Settings → الحساب.
  - Passwords are scrypt-hashed.
  - Sessions are random tokens stored hashed in `sessions`, sent as an HttpOnly, `SameSite=Strict`, Secure cookie, valid for 30 days and revocable.
  - Reset links are hashed, single-use and expire after 60 minutes. The token is in the URL fragment, so it never appears in server logs.
  - Changing the password signs out other devices; resetting it signs out all of them.
- **Isolation, enforced by PostgreSQL rather than the code** (migration 0013):
  - Every financial table has `user_id` with Row Level Security. Each API request runs in one transaction as the restricted role `pfm_app`, with `app.user_id` set from the server-side session (`src/db/tenant.ts`).
  - A query that forgot a `WHERE` still only sees the user's rows, and new rows are stamped with the user automatically.
  - Composite foreign keys `(user_id, x_id)` stop a record from pointing at another user's wallet, category or certificate.
  - The `pfm_app` role has no access to the account tables.
- **Throttling:** sign-in, registration and reset requests are limited per address (and per email), stored in the database. Failed sign-ins are limited per address (30 / 15 min, NAT-friendly), per email + address (10) and per email (20) — the per-email limit only for devices the account does not know: a successful sign-in leaves an HttpOnly `pfm_device` cookie (Path `/api/auth`, hashed in `login_known_devices`), so strangers' failures can never lock a member out of their own devices. Failures are slowed progressively; a password reset clears the throttle and forgets the devices.
- **No account enumeration:** sign-in failures and reset requests answer identically whether or not the email exists. Registration necessarily reports a duplicate email or phone.

### Platform administration (`/admin`)
Administrators get an extra sidebar group:
- **Overview:** accounts, wealth tracked, transactions, health, plans and recent activity.
- **Users:** search, filters and pages, plus a per-user details page.
- **Analytics:** user growth, monthly activity, wealth history, feature usage and the activity timeline.

How it works:
- **Roles:** `users.role` is `user` by default; only the original owner account was made `admin`. No API endpoint can change a role; change it in SQL (`UPDATE users SET role = 'admin' WHERE email = …`).
- **Authorization:** every `/api/admin/*` route is declared `admin: true`. The authentication hook reads the role from the database on each request and answers `403` otherwise. Hiding the menu is cosmetic.
- **Aggregation:** `src/services/admin.service.ts` computes totals in SQL with the same valuation rules as each user's dashboard; wallet signs come from the engine's `WALLET_MOVEMENT_EFFECT`. Only totals leave the database. Results are cached for 30 seconds per server instance.
- **Feature usage:** `activity_events` stores the action and feature only (for example "gold / created"), never amounts. It is written server-side inside the user's own transaction, and page views count once per user, feature and day.
- **Wealth history:** `platform_wealth_snapshots` keeps one row per day, written by Vercel Cron (`CRON_SECRET`) and whenever an admin opens the overview. Past days are not reconstructed, because gold prices aren't kept historically.
- **Future billing:** `users.plan` and `subscriptions` (plan, status, period end, amount, interval) feed the dashboard's MRR and ARR. No payments are processed.
- **Suspended accounts** (`users.status = 'suspended'`) can't sign in, and their sessions stop working.
- **Account status** (user page → «إيقاف الحساب» / «إعادة تفعيل الحساب», `POST /api/admin/users/:id/status`): after a confirmation, suspending ends every session of the account at once; reactivating lets it sign in again; no data is touched. Refused for your own account and for other administrators (one admin can't lock the others out); logged as `admin_user_suspended` / `admin_user_reactivated`. Roles still change only in SQL.
- **System status (`/admin/system`, `GET /api/admin/system`):** each run of the daily job is recorded in `job_runs` (migration 0047: start, end, `ok` / `partial` / `failed`, and per step `ok` / `failed` / `skipped` — step names only, never error text, ids or amounts); the page shows the last runs, a warning when the schedule isn't configured or no run succeeded in 26 hours, the email queue (pending, sending, sent in 24 h, failed / skipped in 7 days), push subscriptions, which integrations are configured (flags only — secrets never leave the server), applied vs. known migrations, and security-log counts for the last 24 hours. `job_runs` is platform-level: no user data and no access for the app role. Locally, the console mailer counts as "sent" while email reads "not configured".
- **Announcements (`/admin/announcements`):** compose (type, title, message, optional internal link, optional email), validated with the API's schema, confirmed before sending to every active account (maintenance notices ignore the "general" preference); the list (`GET /api/admin/announcements`) shows the last 20 with how many accounts received and read each.
- **User detail counts** also cover credit cards, installment plans, stock portfolios, savings clouds and recurring schedules (counts only); feature usage includes recurring transactions, credit cards, installments, stock portfolios, clouds and investment goals.

### Onboarding (`/onboarding`)
New accounts go through a six-step wizard: welcome, profile, what to track, optional starting balances, notification preferences, and done.
- **Saved on the server:** state lives on `users` (`onboarding_step`, `onboarding_data`, `onboarding_completed_at`, plus name, display name and country). Every step is saved, so a refresh, sign-out or another device resumes at the same step.
- **Redirect:** until the wizard is completed, every private page sends the user to `/onboarding`. Accounts that existed before this feature were marked completed by the migration.
- **Starting balances are optional; skipping creates nothing.** Entered values become real records owned by the user:
  - **Cash:** sets the opening balance of the «كاش» wallet as of today.
  - **Bank:** creates a new «البنك» wallet with that opening balance.
  - **Gold:** recorded as a holding today at its current value.
  - These are created once, in one transaction with the "saved" marker.
- **Currency:** EGP (other currencies aren't supported yet).

### Notifications (`/notifications`, header bell, Settings → الإشعارات)
- **Tables:**
  - `notifications`: category (security, certificates, financial, system), type, title, message, in-app action URL, metadata, read state and a `dedupe_key`.
  - `notification_preferences` and `announcements`.
- **Isolation:** Row Level Security like all user data. Users can read, mark read (`read_at` only) and delete their own notifications; only the server creates them.
- **No duplicates:** each scheduled event has a key (for example `cert:<id>:maturity_7:<date>`), with a unique index and `ON CONFLICT DO NOTHING`. Re-runs, refreshes and several servers never duplicate a notification.
- **Reminders** (`src/services/reminders.service.ts`) use the real dates in the database:
  - **Certificate maturity:** 30 days before, 7 days before, the day before, and on maturity.
  - **Certificate returns** (any frequency): 7 days before, the day before, on the day, and after the date if not marked received.
  - **Expenses** (the evening job, `GET /api/internal/evening-jobs`): on every day the account recorded no expense, one reminder saying when it last did. Automatic recurring expenses and fees don't count as recording; an account that joined that day, or was told the same evening that its streak ends, gets none; each reminder replaces the previous evening's. Its own switch: `notification_preferences.in_app_expense_reminder`.
  - **Monthly summary:** sent in the first week of the month.
- **Timing:** "today" is the Africa/Cairo calendar date, computed in the app and passed to SQL. Windows are bounded, so a late run never back-fills old events.
- **When reminders run:** daily at 05:00 UTC through Vercel Cron (`GET /api/internal/daily-jobs`, `Authorization: Bearer $CRON_SECRET`), which also takes the admin wealth snapshot. They also refresh for a user when they sign in.
- **Security notices** (new sign-in, password changed or reset, phone changed) can't be switched off. A new sign-in notice records only the browser and OS and the approximate city and country from Vercel's edge, never the IP address, once per device per day.
- **Announcements:** admins send them with `POST /api/admin/announcements` (announcement, maintenance or product update). They're stored once and delivered to every active account; maintenance notices ignore preferences.
- **Channels:** only in-app delivery exists. Email and push preferences are stored, and the UI says they aren't active yet.

### Import / export (`/import-export`)
- **Import** `.xlsx`, `.xls` and `.csv` (up to 4 MB and 5,000 rows per import) into: transactions (income + expenses in one file), income, expenses, transfers, gold, certificates, wallets/accounts, expense categories and income sources. There is no separate "investments" entity: gold and certificates are the investments.
- **Flow:** `POST /api/imports/analyze` (raw file bytes) → column mapping (automatic from English/Arabic header names, editable) → `POST /api/imports/preview` (every row validated, nothing written) → `POST /api/imports` (commit). The server re-validates on commit; the client can't skip it.
- **Same rules as manual entry:** each row goes through the API's zod schemas and the services' reference rules (active wallet/category/source, not before the wallet's opening date), and the database constraints and Row Level Security still apply. Names are matched with the same normalisation as `normalize_name()`.
- **Duplicates:** income/expenses match on date + amount + wallet + source/category + description; transfers on date + amount + both wallets; gold on date + karat + weight + price; certificates by number; master data by name. Each existing record absorbs one identical row, so re-uploading a file finds every row while genuine identical rows in a new file are kept. Options: skip (default), import anyway, or choose per row.
- **Atomic by default:** all rows in one savepoint; any failure rolls back the whole import (recorded as failed). "Partial" keeps the rows that succeed.
- **History and undo:** `import_batches` (per user, RLS). While an import runs, the transaction-local `app.import_batch_id` tags every created row (`import_batch_id` column default). Undo deletes exactly those rows and refuses when later activity depends on them.
- **Export** (`GET /api/exports?format=xlsx|csv|pdf&scope&range`): generated on the server from the signed-in user's scope only. Excel has a summary sheet and one RTL sheet per dataset with real numbers/dates; CSV is UTF-8 with BOM (several datasets → ZIP); the PDF is an A4 RTL report with an embedded Arabic font (`apps/api/assets/fonts`, IBM Plex Sans Arabic, OFL). Importable sheets use the import headers, so an export can be imported back.
- **Templates:** `GET /api/imports/templates/:dataset?format=xlsx|csv`. The Excel template includes instructions, examples and dropdowns with the user's own wallets/categories.

### Financial journey / gamification (`/progress`, dashboard widget, `/admin/gamification`)
- **Principle:** XP rewards behaviour (tracking, planning, consistency, using the tools) — never amounts of money. Leaderboards show XP, level and league only.
- **Configuration:** XP amounts, scopes and caps live in the `xp_rules` table (seeded by migration 0018; change them with SQL, no deploy). Levels (50, gradually harder: `25·(n−1)·(n+2)` XP), titles, journey stages, achievements, challenges and league rules are in `packages/shared/src/gamification/catalog.ts`. Which API actions count is one map: `apps/api/src/gamification/actions.ts`.
- **Challenges center** (`/progress?tab=challenges`): daily, weekly, monthly and long-term challenges, each with a category (savings, spending, consistency, debt, planning), a difficulty, its period dates and XP. Every period gets the core challenges plus one rotating daily and one rotating weekly challenge, picked from the eligible pool by a hash of the user and period and stored the first time it is evaluated — refreshing or signing in again never changes or duplicates it. A challenge the user can't take (no savings wallet, no target, no debts, no budgets) is listed as locked with what unlocks it. Completed and expired periods are kept as history.
- **Savings challenges** use wallets marked "محفظة ادخار": saving is money entering them from outside (income there, transfers in from other wallets) minus money leaving them (transfers out, expenses); transfers between two savings wallets are not saving. A contribution day is a day on which total savings reached a new high, so moving money out and back in never counts twice and back-dating doesn't create past days. The user's own monthly savings target (≥ 100, a change applies from next month once one is in force) and emergency fund (≥ 1,000; only savings after it is set count; 25/50/75% milestones, 100% unlocks Goal Crusher) are private and never shown on the leaderboard.
- **Judged on a completed month:** savings rate, Monthly Saver and Budget Guardian (every budget held; the month must have spending and a budget set before it ended). **Debt:** a repayment counts only for a debt recorded on an earlier day; nothing rewards borrowing. **Monthly review:** "أنهيت مراجعة الشهر" on the monthly report (this or last month, once each); Financial Reviewer needs reviews in 3 different months.
- **Reversal policy:** rewards are final — the XP ledger is append-only and a completed challenge stays completed if its records are later edited or deleted; every reward is once per period or milestone (unique dedupe key), and amount-based challenges are judged only on completed months. Credit-card challenges are not offered (the app has no credit-card module).
- **Integrity:** the app role can only read its own gamification rows (RLS). All rewards go through `SECURITY DEFINER` functions that act only for `app_user_id()`: `award_xp(action, …)` (takes an action, never an amount; ledger row with a unique dedupe key; referenced record must exist and be the user's; daily/monthly caps — e.g. 20 transactions a month — bound create/delete farming; refusals counted in `xp_denials`), `record_financial_activity()` (streak, once per day), `unlock_achievement()`, `save_challenge_progress()`, `notify_progress()`, `leaderboard()`.
- **Streaks** count days with a meaningful action (create/edit records, set budgets/plans, review the budget or reports) — not logins. "Today" is the Africa/Cairo date (database session timezone).
- **Leagues** are monthly (bronze → diamond); the daily job closes last month (`finalizeLeagues`, idempotent): top 20% promoted (with a minimum XP), bottom 20% demoted, inactive members demoted.
- **Privacy:** everyone appears on the leaderboard by name: the display name, else the first word of the full name; only a user with neither is shown as "عضو #XXXX". The former "hidden" and "anonymous" choices were withdrawn — migration 0032 set every stored value (including profiles created with the old `anonymous` default) to `public`, and `public` is the only value the database accepts. The board carries only name, XP, level and league — never email or any financial data.
- **Goals:** the app has no goals feature yet; `goal_created`, `goal_milestone` and the "Goal Crusher" achievement exist as disabled rules for when it does.

### AI assistant (`/ai-assistant`)
- **Providers (server environment only):** `GEMINI_API_KEY` (or `AI_PROVIDER=gemini` + `AI_API_KEY`) for Google Gemini — default model `gemini-2.5-flash`, override with `AI_MODEL`; `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` also work for questions only. Optional: `AI_BASE_URL`, `AI_DAILY_TOKENS`, `AI_DAILY_QUESTIONS` (questions answered a day per account, 3 unless set; the plan page shows it; a failed question is not counted, and deleting a conversation doesn't give questions back), `AI_DAILY_REQUESTS` (the provider's requests a day for the whole key, 500 unless set: the admin overview shows the requests sent since the provider's day began — midnight Pacific time — against it, and today's questions; counts only, from `ai_usage`), `AI_MAX_OUTPUT_TOKENS`, `AI_TIMEOUT_MS`, and `AI_FREE_TIER=true` for a key on the provider's free tier (the privacy policy and the assistant's consent then say the provider may use what it receives to improve its products). On a free-tier key use a Flash-Lite model (`AI_MODEL=gemini-3.5-flash-lite`): its daily quota, shared by every account, is far larger than Flash's. Without a key the assistant reports that it is unavailable. The account must opt in before anything is sent. **Pro only:** the Free plan's `aiPerDay` limit is 0 (admin › plan settings; a number there opens the assistant to Free accounts), so a Free account can neither agree nor ask; a trial counts as Pro, and when Pro ends the earlier conversations stay to read and delete.
- **Questions** are answered from a snapshot the server calculates (and, with Gemini, read-only lookups: wallet balances, spending by category, budget, debt/loan totals, upcoming card and debt dues — aggregates only; no single transactions, descriptions, notes or people's names are sent).
- **Financial actions (Gemini function calling):** expense, income, transfer between wallets, new debt / loan, debt repayment, loan repayment received, credit-card purchase, credit-card repayment. The model only proposes an allowlisted operation with the user's words (amount, date, names); it never supplies ids, balances or fees. The server reads every argument as untrusted, asks a follow-up when something is missing, unclear, in another currency or matches several records (choices shown as buttons), resolves names only inside the user's own records (Arabic spelling variants and InstaPay ↔ إنستاباي-style aliases), validates with the app's Zod schemas, and stores a preview (`ai_actions`): amount, date, category/wallets, the wallet fee and total, and each balance / card / debt before → after, with warnings. **Nothing runs until the user presses «تأكيد التنفيذ»** — except complete, exactly-matched expense / income / card-purchase commands when the user turned on «تنفيذ مباشر للعمليات البسيطة» (off for every account by default). Transfers, debts, loans and every repayment always need a confirmation; so does an operation identical to one executed in the last two minutes.
- **Execution** goes through the existing services (fees, funds and overpayment rules, card statements, request-id idempotency) inside one transaction with the action's status, under a row lock: a repeated confirmation or retry never runs it twice, a business-rule or database failure rolls the operation back and records the action as failed, and the success message is built from what the database committed. Questions carry a request id too, so a retried question returns its first answer. Prepared actions expire after 30 minutes.
- **API:** `POST /api/ai/ask` (`question`, `conversationId?`, `requestId?`), `POST /api/ai/actions/:id/confirm`, `POST /api/ai/actions/:id/cancel`, `PUT /api/ai/settings` (`directExecution`), `GET /api/ai/status` (`actionsAvailable`, `directExecution`).

### Security
- **Local:** the server binds to `127.0.0.1` and only answers requests whose `Host` is local (`ALLOWED_HOSTS`), which blocks DNS rebinding. CORS is limited to the web origin.
- Every input is validated server-side with the shared zod schemas. NUL characters are rejected, and database rules (e.g. 2–120 association installments) are mirrored in validation so users get field errors.
- All SQL is parameterised; sort columns come from allow-lists, and search text is escaped so `%` and `_` match literally.
- Responses carry `nosniff`, `X-Frame-Options: DENY`, a restrictive CSP and `Cache-Control: no-store`.

### Audit suite
`apps/api/test/audit.test.ts` reconciles every wallet against an independent SQL sum of the base tables, and checks the income / expense / transfer / loan / debt invariants as deltas, edits and deletes included. It also covers the budget, association, gold and certificate formulas, agreement between the dashboard, reports and current month, date and money edge cases, and security. `performance.test.ts` repeats the totals and timing checks at 1,000 and 10,000 transactions.

## API (foundation)
`GET /api/health` · `GET|PATCH /api/settings` · `GET /api/settings/statuses` · `GET|POST|PATCH|DELETE /api/categories` · `GET|POST|PATCH|DELETE /api/wallets` (+`?asOf=`) · `GET|POST|PATCH|DELETE /api/income-sources` (lists take `?status=active|inactive|archived|current|all`) · `GET|POST /api/income|expenses`, `GET|PATCH|DELETE /api/income|expenses/:id` (`?year&month | from&to, walletId, incomeSourceId|categoryId, search, sortBy, sortDir, page, pageSize` — lists also return `total` and `totalAmount`) · `GET /api/income/summary?year&month` · `GET /api/expenses/summary?year&month` · `GET|POST /api/transfers` (POST takes an optional `requestId`), `GET|PATCH|DELETE /api/transfers/:id` (`?year&month | from&to, walletId, search, sortBy, sortDir, page`) · `GET /api/wallets/:id/statement?year&month` · `GET /api/loans|debts/summary?year&month` · `GET|POST /api/loans|debts` (`?year&month | from&to, status, walletId, search, sortBy, sortDir, page`) · `GET|PATCH|DELETE /api/loans|debts/:id` · `POST /api/loans|debts/:id/repayments` · `PATCH|DELETE /api/loans|debts/:id/repayments/:repaymentId` · `GET|POST /api/loans`, `POST /api/loans/:id/repayments` · `GET|POST /api/debts`, `POST /api/debts/:id/repayments` · `GET|POST /api/associations` (`?status`), `GET|PATCH|DELETE /api/associations/:id`, `GET /api/associations/obligations?year&month`, `POST /api/associations/:id/payments`, `PATCH|DELETE /api/associations/:id/payments/:paymentId` · `GET|POST /api/gold`, `PATCH|DELETE /api/gold/:id`, `GET|PUT /api/gold/weight-prices`, `DELETE /api/gold/weight-prices/:id`, `PUT /api/gold/prices` · `GET /api/budgets?year&month`, `PUT /api/budgets/:categoryId` (`{ year, month, scope: default|month, amount|null }`) · `GET /api/dashboard?year&month` · `GET /api/reports/monthly?year&month` · `GET /api/reports/monthly/export.csv?year&month` · `GET /api/reports/annual?year` · `GET /api/ledger?year&month`
