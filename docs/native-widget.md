# Quick-entry home-screen widget (Android + iOS)

A "+" on the phone's home screen that records an expense (or income) without opening the full app.

## Architecture

```
 Home screen widget ──tap +──▶ native quick-entry form ──HTTPS, Bearer device token──▶ Fastify API
 (Glance / WidgetKit)          (Compose / SwiftUI)                                     /api/quick-entry
                                                                                          │
 Capacitor app shell (the same web app as the PWA, loaded from the server)               ▼
   Settings → «ويدجت الإضافة السريعة» → POST /api/account/devices (cookie) ──▶ token ──▶ Keystore / Keychain
                                                                       createExpense / createIncome
                                                                       (same services, RLS, fees,
                                                                        requestId idempotency,
                                                                        budget threshold notices)
```

- **Data stays where it is.** PGlite (local development) / PostgreSQL (production) run on the server; the
  browser never held financial data, so nothing is shared with or copied to the phone except a cache of
  names and today's figures for drawing the widget. No new database, no data migration.
- **The PWA is unchanged.** The native app is a Capacitor shell that loads the same web app from the
  server (`server.url`), so the cookie session, CSRF protection and every screen are the PWA's.
- **No financial logic in the native code.** An entry goes to `POST /api/quick-entry`, which calls the
  app's own `createExpense` / `createIncome` inside the user's request transaction. Wallet balances,
  budgets, reports, fees and budget alerts follow exactly as for an entry made in the app.

## Security

- **Device tokens** (migration 0071, table `device_tokens`): random 256-bit, prefixed `pfmd_`, shown to
  the phone once, stored only as a SHA-256 hash, outside the user-data role (`pfm_app` can't read it).
- They are accepted **only** on `device: true` routes (`/api/quick-entry*`) and **only** as
  `Authorization: Bearer`; those routes never accept the session cookie, and no other route accepts a
  device token. A stolen token can list wallets / categories and add an income or expense — nothing
  else (no reading transactions, no edits, no deletes, no account changes).
- A token ends when unlinked (Settings, or from the widget), after 365 days, after 90 days unused, when
  the password changes or is reset, on "sign out of all other devices", when an admin suspends the
  account, and with the account. At most 10 per account. Linking and unlinking are in the security log.
- On the phone: Android keeps the token encrypted with an AES-GCM key in the Android Keystore and
  excludes it from backups; iOS keeps it in the Keychain (`AfterFirstUnlockThisDeviceOnly`), shared with
  the widget extension through a Keychain access group. The web page never stores it.
- Widget figures are hidden while the app's privacy mode is on.
- Capacitor's call logging is off (`loggingBehavior: 'none'`): its default logs every plugin call's data in
  debug builds, which would put the token in the system log.

## Duplicates, failures, offline

- Each entry the user is making has one `requestId` (UUID). Every retry of it — the user pressing Save
  again, or the client retrying after a lost connection — sends the same one; the server returns the
  first record with `created: false` instead of saving a second one. Income now has the same guarantee
  (`income_transactions.request_id`), also for the app's own income form.
- Success is shown only after the server's 201. A refusal (archived category, a date before the
  wallet's opening, invalid amount…) shows the server's own message in the account's language and saves
  nothing. A 401 unlinks the widget and says to link it again.
- A 5xx carrying the API's own error body means the API answered and rolled back (nothing saved). Any
  other 5xx (a proxy / gateway page, e.g. 502 / 504) or a lost connection means the outcome is unknown:
  the form says the save isn't confirmed, and pressing Save again resends the same `requestId`.
- **Offline: a connection is required** (decision: no offline queue). Without one the form says the
  entry was not saved and keeps what was typed. A queued entry could be refused later by rules only the
  server knows (wallet opening date, archived category, fee rules), so it is not offered.

## Platforms

| | Android | iOS |
|---|---|---|
| Widget | Jetpack Glance, 1×1 ("+") to 4×1 ("+" + today's spending + budget left) | WidgetKit, small ("+") and medium |
| "+" opens | Translucent native Compose form over the home screen — the app is not opened | Native SwiftUI sheet in the app (see limitation) |
| Without any UI | — | Shortcuts / Siri / Action button: "Add an expense" App Intent asks amount, category and wallet in system UI and saves without opening the app |
| Token | Android Keystore (AES-GCM), not backed up | Keychain, access group shared with the extension |
| Refresh | After each save, link, privacy toggle and when the app goes to background; system fallback 30 min | WidgetCenter reload after each save / link / privacy toggle; fallback at midnight |

**iOS limitation (platform):** a WidgetKit widget can't contain a text field or present a form, and
interactive widget buttons can only run an App Intent without UI. The closest equivalents are used: the
widget's "+" opens the app straight into the native quick-entry sheet (the web app isn't needed for it),
and the "Add an expense" App Intent lets the user record an expense from Shortcuts, Siri or the Action
button without the app opening at all.

## Setup

### Server

Migration `0071_device_tokens` must be applied (additive: one new table, one nullable column).
Locally it applies on `npm run dev`. **Production needs your approval.**

### Android (Windows / macOS / Linux)

Requires JDK 21 and the Android SDK (platform 36).

```sh
cd apps/mobile
PFM_SERVER_URL=https://your-app.example.com npx cap sync android   # default: http://10.0.2.2:5173 (emulator → this PC)
cd android && ./gradlew assembleDebug testDebugUnitTest
```

For the local dev server from the emulator, the API must accept the host `10.0.2.2` (`ALLOWED_HOSTS`)
and Vite must listen on all interfaces. `PFM_BUILD_DIR` moves Gradle's build outputs to another drive.

### iOS (macOS with Xcode 15+ only)

```sh
cd apps/mobile && PFM_SERVER_URL=https://your-app.example.com npx cap sync ios
gem install xcodeproj && ruby ios/scripts/add-quick-entry-widget.rb
open ios/App/App.xcodeproj
```

In Xcode: set your Team on the `App` and `QuickEntryWidget` targets; enable the App Group
`group.app.mali.finance` and Keychain Sharing (the entitlements files already list them); build.

### Using it

Open the app on the phone → Settings → Account → «ويدجت الإضافة السريعة» → «ربط الويدجت بهذا الهاتف»,
then on Android «إضافة إلى الشاشة الرئيسية» (the system asks to confirm), or add it from the home
screen's widget list (the only way on iOS). Linked phones are listed (and can be unlinked)
in the same card, also from the PWA.
