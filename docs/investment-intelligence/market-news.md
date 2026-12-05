# Market Intelligence & News: sources, rules and proposals

Status: **built 2026-11-07 (Step E), with no migration, no new notification and no XP.** **Step E.2 (same day) connected public news sources** with migration `0097_market_news_integrity`, approved by you; see section 7.

Routes:
- `/investments/intelligence/news`
- `/investments/intelligence/news/:key` (`article-<id>`, `action-<id>` or `dividend-<id>`)

Code: [market-intel.ts](../../packages/shared/src/investments/market-intel.ts) (the rules), `marketIntel()` in [investment-intelligence.service.ts](../../apps/api/src/services/investment-intelligence.service.ts), and [market-intel.tsx](../../apps/web/src/features/investments/market-intel.tsx).

## 1. Source research (2026-11-07)

I verified only what is stated below. **No source is connected,** because none was confirmed to be free and allowed for reuse in a multi-user app.

| Source | What it offers | Access | Free | Licence and reuse | Decision |
|---|---|---|---|---|---|
| EGX (egx.com.eg) | Company disclosures on its website and trading screens | Website. No public API or RSS found | — | No terms of use found. EGX market data is distributed exclusively through its subsidiary EGID (Egypt for Information Dissemination) | **Not used.** Would need EGX or EGID licensing |
| FRA (fra.gov.eg) | Regulatory decisions; financial statements published where FRA designates | Website | — | No reuse terms found | **Not used.** Official links are recognised when you enter them |
| Company investor-relations pages | Each company's own announcements | Website, varies by company | — | Varies; no common feed | **Not used.** Your links are recognised when you enter them |
| EODHD (already integrated for prices) | News API covering EGX tickers | API key | **Paid** ("All World Extended" and above) | Plan pages show "personal use"; no published redistribution terms for news | **Not used.** Needs your approval and written licence confirmation |
| Finnhub | Company news | API | Free tier | Secondary sources only: free tier US-only and non-commercial. Official terms not checked | **Not used** |
| Oanor "EGX API" | Unofficial EGX data | API, freemium | Partly | Third-party reseller; an earlier review found its source is TradingView's public scanner | **Rejected** (unofficial) |
| Mubasher, Zawya, Arab Finance, Enterprise | EGX news | Websites / subscriptions | No | No public syndication terms found | **Not used.** Licensed publishers, would need contracts |
| News aggregators (NewsAPI, WorldNewsAPI) | General news including Egypt | API | Limited free tiers | Not verified for EGX disclosures or commercial redistribution | **Not used** |

Sources checked during the research:
- [EODHD EGX listing](https://eodhd.com/exchange/EGX)
- [EODHD plan page (ELWA.EGX)](https://eodhd.com/financial-summary/ELWA.EGX)
- [EGID (FIX Trading)](https://www.fixtrading.org/groups/egypt-for-information-dissemination)
- [Oanor EGX API](https://www.oanor.com/api/egx-api)
- [FRA ESG disclosures](https://fra.gov.eg/en/?p=13761632)
- [Mondo Visione: EGX electronic disclosure](https://mondovisione.com/media-and-resources/news/egx-launches-electronic-disclosure-system-2015421/)

**To connect a source later:** the existing news pipeline (`market-data/news.ts` and `refreshNews`) accepts any `NewsProvider`. It stores only the headline, link, publisher, publication time and retrieval time, de-duplicated, and only for your verified tickers. Connecting one needs your approval, the licence terms in writing, and the provider's key in the server environment. Not scraping, and no undocumented endpoints.

## 2. What the page shows

- **Licensed headlines,** only while a licensed news provider is active. Each keeps its original link, publisher (the link's host when the provider gives none), publication time and retrieval time.
- **Your recorded events:** cash dividends (expected, announced, confirmed, received or cancelled) and corporate actions (bonus shares, split, rights, spin-off). Each shows its own announcement, ex, record, effective, payment and subscription dates, your source reference, and your verification. **A missing date stays missing.** For example, dividend records have no announcement date.

## 3. Rules (deterministic, no AI)

- **Reliability:**
  - *Official disclosure* only for links on `egx.com.eg` or `fra.gov.eg`. For an event, also only when you marked it verified.
  - *Licensed publisher:* a licensed provider's verified record.
  - *Established news source:* a short, editable host list.
  - *Recorded by you:* your own record.
  - *Unverified:* everything else.
- **Event type from a headline:** fixed Arabic and English word rules, covering dividend, general assembly, capital increase, split, bonus, rights, merger, earnings, financial statements, suspension, resumption and disclosure.
- **Article impact:**
  - **Direction:** taken from fixed positive and negative word lists in the headline. The matched words are shown as evidence.
  - **Both kinds of word:** the reading is neutral, with low confidence.
  - **No matched words:** "insufficient".
  - **Confidence ceiling:** never high. It reaches medium only with two or more matched words and a licensed or official source.
- **Event impact:**
  - **Cash dividend:** positive, because cash goes to holders.
  - **Bonus shares or split:** neutral, because the value doesn't change by itself.
  - **Rights:** neutral, explained as dilution unless you subscribe.
  - **Spin-off:** neutral, because value and cost are split.
  - **Cancelled:** no effect.
  - **Confidence:** low when unverified, medium when verified, and high only when verified against an official link.
- **Duplicates:** headlines with word overlap of at least 0.7, about the same stock, within 3 days, count as one story. The most reliable, then earliest, report leads. Every report keeps its own link.
- **Relevance score:**

  | Component | Points |
  |---|---:|
  | Held stock | 30 |
  | Watched stock | 20 |
  | Each reliability step | +5 |
  | Event date within 30 days | +10 |
  | News from the last 7 days | +5 |

- **Sentiment:**
  - **Counted:** articles only (not events), each story once, within the chosen window and scope.
  - **Minimum sample:** at least 5 distinct stories with a tone, otherwise "insufficient data".
  - **Positive or negative:** at least 60% of stories, with the other side under 20%.
  - **Mixed:** both sides at 30% or more.
  - **Neutral:** anything else.
  - **Not market direction,** and the page says so.

## 4. Privacy, copyright, integrity

- **Copyright:** article text is never stored or shown, only the headline and a link to the original (opened with `noopener noreferrer`). There is no summary, because nothing exists to summarise without the text.
- **Account isolation:** the stored headlines are shared provider data, matched only to your own stocks under Row Level Security. Another account sees none of your items, and your item keys return 404 for them.
- **No writes:** the page writes nothing. No record, notification, stock interaction or XP. It calls the news service, not the existing `/api/investments/news` route, which records a stock interaction.
- **No AI:** no AI provider is called. No personal or financial data leaves the server.

## 5. Proposals awaiting your approval (not built)

### A. Official disclosure links for any company announcement (migration)

**Why:** dividends and corporate actions can already carry an official link, but a general disclosure (results, a general-assembly notice, a suspension, material news) has nowhere to be stored.

Proposed `0097_market_disclosures`:

```sql
CREATE TABLE investment_disclosures (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL DEFAULT current_user_id() REFERENCES users(id) ON DELETE CASCADE,
  asset_id      BIGINT NOT NULL,
  event_type    TEXT NOT NULL CHECK (event_type IN ('general_assembly','capital_increase','merger','earnings','financial_statements','suspension','resumption','disclosure','other')),
  headline      TEXT NOT NULL CHECK (length(btrim(headline)) BETWEEN 3 AND 300),
  url           TEXT NOT NULL CHECK (url ~ '^https://'),
  publisher     TEXT CHECK (length(publisher) <= 200),
  announced_on  DATE,
  effective_on  DATE,
  verification  TEXT NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified','user_verified')),
  notes         TEXT CHECK (length(notes) <= 500),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, asset_id, url),
  FOREIGN KEY (user_id, asset_id) REFERENCES investment_assets(user_id, id) ON DELETE CASCADE
);
-- Row Level Security as on the other investment tables (own rows only), updated_at trigger, audit_log trigger.
```

- **Shape of the data:** a short headline, a link and your own short note. No article text.
- **Additive:** no existing row, table or function changes.
- **Rollback:** before use, a follow-up migration drops the table. After use, dropping it deletes your entries, which would need your approval.
- **Effect on existing data:** none.
- **XP:** none.

The page would add a small "Add an official disclosure link" form. Entries would show as "recorded by you", and only links on official hosts as official.

### B. News notifications

These need a new notification kind and checks in the daily job, with one notification per held stock and item (deduplicated), following your notification preferences. The kinds would be: a new official disclosure for a held stock, a dividend announcement, or an important event.

- **Without a licensed source:** the only new items would be events you entered yourself, so notifying you about them adds little.
- **Recommendation:** decide together with connecting a licensed source.

## 6. Known limitations

- **No live news:** without a licensed source, the page shows only your recorded events.
- **No market-wide news:** the existing pipeline keeps only articles about your verified tickers, even with a provider.
- **Headlines only:** impact and sentiment read only the headline (no text is stored), so their confidence is capped.
- **Fixed lists:** the established-publisher list and the word lists are fixed judgement lists, editable in code.

## 7. Step E.2: connected news sources (built 2026-11-07)

Approved by you after the Step E.1 proof of concept. You handle the legal and usage terms of these sources separately; this section records only what was built.

### Sources

| Source id | Publisher | Language | Read from | Time |
|---|---|---|---|---|
| `arabfinance_ar` | Arab Finance | Arabic | the Google News sitemap (`sitemap-google-news.xml`), Arabic items | `news:publication_date` (with its zone) → **publisher** |
| `arabfinance_en` | Arab Finance | English | the same sitemap, English items | `news:publication_date` (with its zone) → **publisher** |
| `almal_ar` | Al Mal News | Arabic | 3 listing pages (stocks, economy-markets, latest) | the article page's own `article:published_time` → **publisher**; else the sitemap's time read as Africa/Cairo → **sitemap** |
| `dailynewsegypt_en` | Daily News Egypt | English | business RSS feed | `pubDate` → **publisher** |

- **Arab Finance since 2026-11-30:**
  - Its redesign removed the RSS feeds: every `/{ar,en}/rss/rssbycat/1..10` URL answers 404.
  - Both sources now read the Google News sitemap. The site publishes it for news aggregators, and `robots.txt` allows it. It lists about 55 of the latest stories, each with its headline, link, time and language.
  - Article links are now slugs (`/<lang>/news/newdetails/<slug>`), not numeric ids.
  - The site streams each page's `<title>` after `</head>`. The link check reads on to that title only, and never keeps the page body.
  - A story listed again under a new link isn't stored twice: the same headline from the same source within a day is skipped.
- **Defined but off:**
  - `amwalalghad_en`: it added no unique coverage in the proof of concept.
  - `investgate_en`: its parser is fixed, but the source isn't revalidated yet.
- **Not used:** Mubasher (stale feeds, and headlines that lead to other articles).
- **Choosing sources:** set `NEWS_SOURCES` to `off`, `all`, or a comma list of ids. If it's unset, the four sources above are used.

### Pipeline

The code is in `apps/api/src/market-data/`: `polite-http.ts`, `news-sources.ts`, `news-refresh.ts` and `news-schedule.ts`.

**Schedule:**
- The long-running server (`server.ts`) refreshes every 20 minutes, counted from the end of the previous run, so runs never overlap. A second concurrent call is also refused.
- `GET /api/internal/news-refresh` does the same for an outside scheduler. It needs the cron secret.
- The daily job and the price refresh are unchanged. News doesn't need the price provider.

**HTTP behaviour:**
- one clear user agent and a 20 s timeout
- at least 3 s between requests to the same host; sources on different hosts run in parallel
- retries only for temporary failures: network errors, 5xx, and 429 (following `Retry-After` up to 60 s), waiting 5 s then 15 s
- a refusal (401, 403 or a firewall page) is never retried
- redirects are followed by hand: at most 5, http(s) only, and each one must stay on the source's own hosts

**Article pages:** they're read only up to `</head>`, for the title and publication time. Article text is never stored.

**Stored per story** (`market_news`):
- the original headline, link and publisher, kept as received
- the publication time and its kind: publisher, feed update or sitemap
- the retrieval time (first seen) and the language
- the link-check status, `checked_at`, and `final_url` when the link led elsewhere
- the matched tickers

Feed text that changes later never overwrites the stored headline. A story with no known time isn't stored, and is tried again next run.

**Al Mal sitemap:** it's needed only when an article page carries no time. It's read with `If-None-Match` / `If-Modified-Since`, and at most every 30 minutes per process.

**Health:** each refresh writes one `market_data_runs` row per source (kind `news`) with its counts (feeds read and failed, retries, new stories, checks by status, deferred, too old, offsite, without a time) and the failed feeds. The page shows each source's last run, story count, newest story and link-check results.

### Link check (headline to destination)

The destination page's `og:title` (or `<title>`) is compared with the feed headline. Both directions of distinctive-word overlap are scored, ignoring the publisher's name.

| Status | Rule | Used for matching, sentiment, scanner and risk context |
|---|---|---|
| `verified_match` | score at least 0.6 | Yes |
| `likely_match` | score at least 0.3 | Yes |
| `unverifiable` | page unreachable or untitled, offsite redirect, score from 0.15 to 0.3, or not checked yet (`checked_at` empty) | No |
| `mismatch` | a usable title scoring below 0.15, or a redirect to another article id | No |

- **Retries:** at most 40 links are checked per source per run, newest first. An unverifiable story from the last 7 days is re-checked after an hour.
- **Exclusions:** mismatched and unverifiable stories stay listed with their status and original headline and link. They name no company and link no stock.
- **Why 0.15:** below that, practically no word is shared with the page, so it's another article. Arabic plurals and rewrites, for example "سعر/أسعار", can share few words with the same story, so a score from 0.15 to 0.3 isn't proof of a different article.

### Company matching

- **Data:** `packages/shared/src/investments/egx-companies.data.ts` holds 277 tickers with English names from EODHD's public listing. Refresh it with `scripts/news/refresh-egx-companies.ts`. Hand-kept Arabic and English aliases are in `egx-aliases.ts`.
- **Matching by ticker:** in capitals, excluding a stop list (MENA, EAST, AUTO, …).
- **Matching by name or alias:** by listed name (generic-only names are dropped) or by alias. Arabic attached prefixes (و ف ب ل ك, لل) and spelling variants (ة/ه, ى/ي, أ/إ/آ) are handled.
- **Not matched:**
  - a name that fits several companies, such as "اوراسكم" for ORAS, ORHD or OIH
  - sports headlines
  - bare "Elsewedy"/"السويدي", which also name the university and academy
- **Your stocks:** each is linked by its own symbol when the list has it, else by a name naming exactly one company. For example, "cib" gives COMI and "مدينه مصر" gives MASR.

### Duplicates and related stories

- **Within a source:** each article is kept once, by canonical link (tracking parameters, fragment and trailing slash ignored), then by the feed's id.
- **Across sources:** near-identical wording (at least 0.7 overlap, within 3 days) counts as one story. Both items need either a shared stock of yours, or no stock and the same language. A shared company alone never merges two stories.
- **Across languages:** an Arabic and an English story with the same companies and event type within 24 hours are shown as *related*, not merged.

### Other pages

Stock Deep Analysis, Portfolio Intelligence, the scanner's stock page and Risk & Exit show up to 5 recent verified stories about their stocks, marked context only. News isn't an input to any indicator, signal, score or exit level.

### Migration `0097_market_news_integrity`

- **Change:** adds `language`, `time_kind`, `integrity`, `final_url` and `checked_at` to `market_news`, plus an index on `integrity`.
- **Additive:** all columns are nullable, so a licensed provider's rows keep NULL.
- **Rollback:** `DROP INDEX idx_market_news_integrity; ALTER TABLE market_news DROP COLUMN language, DROP COLUMN time_kind, DROP COLUMN integrity, DROP COLUMN final_url, DROP COLUMN checked_at;`

## 8. Step E.3: search and production scheduling (2026-11-07)

### News search

The search field ("company, ticker or headline") is defined once in `packages/shared/src/investments/news-search.ts`, used by both the page and the API.

- **Normalization:** the query is normalized like headlines: case, diacritics and tatweel removed, أ/إ/آ → ا, ة → ه, ى → ي, punctuation dropped. It's then split into words.
- **A story matches when either:**
  - every query word appears in its headline (or a recorded event's title), or in the names and tickers of its linked stocks and assigned companies. This covers full and partial headlines in either language, in any word order.
  - the query names a listed company and the story is assigned to that company. "Names" means the query starts a ticker or appears in the reference English name or an Arabic/English alias. So "Fawry", "فوري" and "FWRY" find the same stories in both languages.
- **Unusable stories:** only usable stories are assigned companies. So an unchecked, mismatched or unverifiable story is found by its own words only, never by a company it might be about. It's always shown with its status.
- **Ambiguous names:** "اوراسكم" finds the stories of all three Orascom companies but assigns none of them.
- **Request:** `GET /api/investments/intelligence/news?q=` takes at most 500 characters; the page sends at most 120.
  - The API searches every stored story in the 180-day window (up to 500 found), not only the newest 400 the page loads without a search.
  - It returns only what it finds. Recorded events stay in the response, because their titles are written on the page, which filters every item by the same rule.
  - Story grouping and related links are read on the whole set first, so they don't change with a search.
- **Page:** sends the search 350 ms after typing stops. It keeps the current list, already filtered by the same rule, until the answer arrives, so no unfiltered result is ever shown. Source, language, date, company, verification, type and sort filters apply on top of the search.
- **Opening a story:** `GET /news/article-<id>` loads the story by its id, so a story found by a search but older than the newest 400 still opens.

**Root cause of the earlier problem:** the field was a plain lowercase substring test on the page, over only the stories already loaded (the newest 400 plus those naming your stocks). As a result:
- older stories were never found
- Arabic spelling variants (أ/ا, ة/ه, diacritics) didn't match
- company names were compared in English only, so an Arabic name or alias never found an English story, and the reverse

### Production scheduling (not configured; nothing deployed)

The 20-minute refresh runs inside the long-running server (`server.ts`). A serverless deployment (Vercel) has no long-running process, so it needs an outside scheduler that calls the cron endpoint:

| Item | Requirement |
|---|---|
| Endpoint | `GET https://<production host>/api/internal/news-refresh` |
| Authentication | Header `Authorization: Bearer <CRON_SECRET>`, the same secret the existing daily cron uses. Without it, or with a wrong one, the endpoint answers 404 (compared in constant time). Keep the secret only in the scheduler's secret store and the deployment's environment, never in the repository, a URL or a log. |
| Cadence | Every 20 minutes (`*/20 * * * *`). Less often is safe: a run picks up everything still in the feeds. More often adds load on the publishers and isn't needed. |
| Run time | 2–9 minutes for the four sources at 40 link checks each, because of the 3 s per-host gap, the retries and Al Mal's slow pages. The function's maximum duration must cover this. Otherwise lower the checks per run, or call it once per source. Either is a code change that needs approval. |
| Overlap | Inside one process, a second call while a run is going returns `{ skipped: 'running' }`. On serverless, two invocations are separate processes and that guard does not cover them. So the scheduler must not start a run while the previous one is still going (most schedulers have a "no concurrent runs" option), or a database-level lock (`pg_try_advisory_lock`) must be added first. A double run is still safe for data: inserts are `ON CONFLICT DO NOTHING` and rechecks only update their own columns. It would only double the requests to the publishers. |
| Plan limits | Vercel Cron's minimum interval depends on the plan (the Hobby plan runs crons at most once a day). A 20-minute cadence needs a plan or an outside scheduler that allows it. Any paid service needs your approval. |
| Turning it off | Set `NEWS_SOURCES=off` in that environment, or stop the scheduler. `NEWS_SCHEDULE=off` stops only the in-process timer of a long-running server. |
| Health | Each call returns the per-source outcome. Every run writes one `market_data_runs` row per source, and the news page shows the last run of each. |

**Local (unchanged):** the dev server runs the timer 30 s after start, then every 20 minutes after each run ends.
- `tsx watch` restarts the API when an API or shared file changes, and every restart starts the timer again (first run 30 s later).
- Editing those files while a refresh runs therefore interrupts it. Data stays consistent (each insert is one statement), but that run writes no run-log row.
