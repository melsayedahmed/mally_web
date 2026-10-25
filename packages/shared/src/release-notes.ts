/**
 * Release notes from commit messages, for Latest updates. No AI and no
 * network: the commits of this repository are written as user-facing prose,
 * so each meaningful commit becomes one short note — its subject and the
 * first point of its body — or, when every bullet of the body is a
 * "- Topic: what changed" line, one note per topic. Internal work (tests,
 * refactoring, dependency bumps, CI, docs, formatting, merges) is left out,
 * and so is anything that looks like a credential. Technical details (file
 * paths, code, commit and migration numbers, schema terms) are removed.
 *
 * Arabic: a commit may end its body with a "بالعربية:" line followed by
 * "- العنوان: الوصف" bullets, one per English note in the same order. There
 * is no machine translation (no paid API, no dependency): a note without an
 * Arabic bullet gets an Arabic summary of the areas of the app it changed
 * (release-areas.ts), and only when none is found is it English only.
 */
import { arabicSummary } from './release-areas';
import type { AppUpdateCategory } from './updates';

export interface ReleaseCommit {
  sha: string;
  /** The full message: subject, blank line, body. */
  message: string;
  /** The files it changed (for the Arabic summary); absent in releases built before they were recorded. */
  files?: string[];
}

export interface ReleaseNote {
  /** English. */
  title: string;
  body: string;
  category: AppUpdateCategory;
  /** From the commit's "بالعربية:" section, else a summary of the areas it changed; null when neither exists. */
  titleAr: string | null;
  bodyAr: string | null;
}

/** At most this many notes per release (the rest are small enough to leave out). */
export const MAX_RELEASE_NOTES = 12;

const CONVENTIONAL = /^(\w+)(?:\([^)]*\))?!?:\s*/;
const CONVENTIONAL_CATEGORY: Record<string, AppUpdateCategory | null> = {
  feat: 'feature',
  feature: 'feature',
  fix: 'fix',
  bugfix: 'fix',
  hotfix: 'fix',
  perf: 'improvement',
  improve: 'improvement',
  security: 'security',
  sec: 'security',
  // Internal work: never a note.
  chore: null,
  refactor: null,
  test: null,
  tests: null,
  ci: null,
  build: null,
  deps: null,
  docs: null,
  style: null,
  lint: null,
  wip: null,
  revert: null,
  release: null,
};

/** Internal work named in plain words ("Card tests: …", "Refactor …", "Bump vite", "Merge branch …"). */
const INTERNAL =
  /^(?:merge\b|revert\b|fix(?:es|ed)?\s+(?:a\s+|the\s+)?typos?\b|wip\b|bump\b|refactor|chore\b|lint|format|typo|ci\b|tests?\b|specs?\b|docs?\b|readme\b|(?:update|upgrade|bump)\s+(?:deps|dependencies|packages?|lock\s*file|package-lock))|^[^:]{0,40}\b(?:tests?|refactor(?:ing)?|lint|ci|deps|dependencies)\s*:/i;
/** Credential-looking text: such a note is dropped whole, never shown redacted. */
const SECRET =
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@|\b[A-Z][A-Z0-9_]{2,}=\S{6,}|\b[A-Za-z0-9+/_-]{40,}={0,2}/;
/** A sentence about how it was built rather than what changed for the user. */
const TECHNICAL =
  /\b(?:migrations?|schema|columns?|tables?|index(?:es)?|endpoints?|api routes?|row level security|rls|sql|refactor(?:ed|ing)?|tests?|typecheck(?:ed)?|lint|bundle|esbuild|vite|fastify|pglite|neon|vercel|cron|commit|repo(?:sitory)?|atomic|row lock|idempoten\w*|[a-z]+_[a-z_]+)\b/i;
/** Trailers and tool lines at the end of a message. */
const TRAILER = /^(?:[A-Z][\w-]*:\s.*@.*|Signed-off-by:.*|Reviewed-by:.*|Change-Id:.*|🤖.*|Generated with .*)$/i;

const SECURITY_WORDS = /\b(?:security|secure|password|passkey|two-factor|2fa|sign[- ]in protection|permission|vulnerab\w*|encrypt\w*|xss|csrf|session expir\w*)\b/i;
const FIX_WORDS = /\b(?:fix(?:es|ed)?|bug|crash\w*|broken|wrong|incorrect(?:ly)?|no longer|resolv\w*|correct(?:ed|ion|ions)?|mistak\w*|flicker\w*|regression)\b/i;
const NEW_WORDS = /\b(?:new|add(?:s|ed)?|introduc\w*|now (?:you )?can|lets you|you can now)\b/i;
const FINANCIAL_WORDS = /\b(?:balances?|zakat|interest|rounding|calculation\w*|fees?|installments?|repayments?|debts?|valuation|profit|loss)\b/i;
const IMPROVE_WORDS = /\b(?:improv\w*|faster|quicker|clearer|better|redesign\w*|refin\w*|polish\w*|simplif\w*|smoother|performance|speed)\b/i;

/**
 * A category from what the text says (a conventional prefix wins when there
 * is one). Security only when the title says so: descriptions mention
 * security in passing.
 */
export function categorize(text: string, prefix?: AppUpdateCategory | null, title = text): AppUpdateCategory {
  if (prefix) return prefix;
  if (SECURITY_WORDS.test(title)) return 'security';
  if (FIX_WORDS.test(text)) return 'fix';
  if (NEW_WORDS.test(text)) return 'feature';
  if (FINANCIAL_WORDS.test(text)) return 'financial';
  if (IMPROVE_WORDS.test(text)) return 'improvement';
  return 'feature';
}

const sentenceCase = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const withPeriod = (s: string) => (!s || /[.!?…]$/.test(s) ? s : `${s}.`);

/** At most `max` characters: whole sentences when they fit, else cut at a word. */
function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const sentences = s.slice(0, max).match(/^.*[.!?](?=\s)/s)?.[0];
  if (sentences && sentences.length > max / 2) return sentences;
  const cut = s.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
}

/** The user-facing part of a text: no code, paths, ids or build/schema sentences. */
export function cleanText(text: string): string {
  const stripped = text
    .replace(/`[^`]*`/g, '')
    .replace(/\b[\w./-]+\.(?:tsx?|jsx?|mjs|cjs|json|sql|css|ya?ml|md|env)\b/g, '')
    .replace(/\s*\([^()]*\)/g, (m) => (TECHNICAL.test(m) || /\b(?:\d{4}|[0-9a-f]{7,40})\b/.test(m) ? '' : m))
    .replace(/\b[0-9a-f]{7,40}\b/g, (m) => (/[a-f]/.test(m) && /\d/.test(m) ? '' : m))
    .replace(/\s+/g, ' ')
    .trim();
  let out = stripped
    .split(/(?<=[.!?;])\s+/)
    .filter((s) => !TECHNICAL.test(s))
    .join(' ');
  // A sentence dropped inside parentheses leaves one open: cut it there.
  if ((out.match(/\(/g) ?? []).length > (out.match(/\)/g) ?? []).length) out = out.slice(0, out.lastIndexOf('('));
  // What a removed path or id leaves behind: "(see )", "… in." → "…."
  return out
    .replace(/\s*\((?:see|in|at|cf\.?)?\s*\)/gi, '')
    .replace(/\s+(?:in|at|see|from|to|of|by)\s*(?=[.,;!?]|$)/gi, '')
    .replace(/\s*[—–]\s*(?=[.,;!?]|$)/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[\s;,]+$/, '')
    .trim();
}

/** The bullets of a body ("- …", continuation lines joined). */
function bullets(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split('\n')) {
    const m = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (m) out.push(m[1]!.trim());
    else if (out.length && line.trim() && /^\s{2,}/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
  }
  return out;
}

/** "Gold & Silver: …": a short label (at most four words, not a path) before a colon. */
const TOPIC = /^([A-Z][\w&'’ -]{1,40}):\s+(.+)$/s;
function topicOf(text: string) {
  const m = TOPIC.exec(text);
  return m && m[1]!.trim().split(/\s+/).length <= 4 ? { label: m[1]!.trim(), text: m[2]! } : null;
}

/** Starts a commit's Arabic notes (a line of its own). */
const ARABIC_SECTION = /^[ \t]*(?:بالعربية|بالعربي|العربية|Arabic)[ \t]*:[ \t]*$/m;
const ARABIC_LETTERS = /[\u0600-\u06FF]/;

/** "- العنوان: الوصف" → the Arabic title and description of one note, or null. */
function arabicText(item: string | undefined): { titleAr: string; bodyAr: string } | null {
  const m = item ? /^([^:\n]{1,60}):\s+(.+)$/s.exec(item) : null;
  if (!m || !ARABIC_LETTERS.test(m[1]!) || m[1]!.trim().split(/\s+/).length > 6 || SECRET.test(item!)) return null;
  const titleAr = clip(cleanText(m[1]!).replace(/[.;:،؛]+$/, ''), 80);
  const bodyAr = clip(withPeriod(cleanText(m[2]!)), 400);
  return titleAr && bodyAr.length >= 4 ? { titleAr, bodyAr } : null;
}

/** An Arabic bullet without a "العنوان:" — its text alone, or null. */
function arabicSentence(item: string | undefined): string | null {
  if (!item || !ARABIC_LETTERS.test(item) || SECRET.test(item)) return null;
  const text = clip(withPeriod(cleanText(item)), 400);
  return text.length >= 4 ? text : null;
}

/**
 * A note's Arabic: its own "العنوان: الوصف" bullet; else its Arabic sentence
 * under a title naming the areas it changed (or the sentence's start); else
 * the summary of those areas alone; else none.
 */
function arabicFor(n: Omit<ReleaseNote, 'titleAr' | 'bodyAr'>, item: string | undefined, files: readonly string[]): { titleAr: string; bodyAr: string } | null {
  const own = arabicText(item);
  if (own) return own;
  const sentence = arabicSentence(item);
  const summary = arabicSummary(n, files);
  if (sentence) return { titleAr: summary?.titleAr ?? clip(sentence.replace(/[.;:،؛]+$/, ''), 80), bodyAr: sentence };
  return summary;
}

function note(rawTitle: string, rawBody: string, prefix: AppUpdateCategory | null | undefined): Omit<ReleaseNote, 'titleAr' | 'bodyAr'> | null {
  if (SECRET.test(rawTitle) || SECRET.test(rawBody)) return null;
  const title = clip(sentenceCase(cleanText(rawTitle).replace(/[.;:]+$/, '')), 80);
  const body = clip(withPeriod(sentenceCase(cleanText(rawBody))), 400);
  if (!title || body.length < 8 || INTERNAL.test(title)) return null;
  // The category comes from the title and the first sentence (later details mention everything).
  return { title, body, category: categorize(`${title} ${body.split(/(?<=[.!?])\s/)[0]}`, prefix, title) };
}

/** The notes of one commit: one per topic bullet, else one for the whole commit. */
export function notesFromCommit(message: string, files: readonly string[] = []): ReleaseNote[] {
  const lines = message.replace(/\r\n/g, '\n').split('\n');
  let subject = (lines[0] ?? '').trim();
  const full = lines
    .slice(1)
    .filter((l) => !TRAILER.test(l.trim()))
    .join('\n');
  const split = ARABIC_SECTION.exec(full);
  const body = (split ? full.slice(0, split.index) : full).trim();
  const arabic = split ? bullets(full.slice(split.index + split[0].length)) : [];
  const withArabic = (n: Omit<ReleaseNote, 'titleAr' | 'bodyAr'> | null, i: number): ReleaseNote | null =>
    n && { ...n, titleAr: null, bodyAr: null, ...arabicFor(n, arabic[i], files) };
  if (!subject || INTERNAL.test(subject)) return [];
  let prefix: AppUpdateCategory | null | undefined;
  const conv = CONVENTIONAL.exec(subject);
  if (conv && conv[1]!.toLowerCase() in CONVENTIONAL_CATEGORY) {
    prefix = CONVENTIONAL_CATEGORY[conv[1]!.toLowerCase()];
    if (prefix === null) return [];
    subject = subject.slice(conv[0].length);
  }
  const items = bullets(body);
  const topics = items.map(topicOf);
  if (items.length > 1 && topics.every(Boolean)) {
    return topics.map((t, i) => withArabic(note(t!.label, t!.text, prefix), i)).filter((n): n is ReleaseNote => n !== null);
  }
  // The first point: the first bullet, else the first paragraph that isn't a "Section:" heading.
  const first =
    items[0] ??
    body
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .find((p) => p && !p.endsWith(':'));
  const n = withArabic(note(subject, first || subject, prefix), 0);
  return n ? [n] : [];
}

/** Notes for a release: every commit's, in order, without repeated titles, at most MAX_RELEASE_NOTES. */
export function releaseNotes(commits: readonly ReleaseCommit[]): ReleaseNote[] {
  const seen = new Set<string>();
  const out: ReleaseNote[] = [];
  for (const c of commits) {
    for (const n of notesFromCommit(c.message, c.files)) {
      const key = n.title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(n);
      if (out.length === MAX_RELEASE_NOTES) return out;
    }
  }
  return out;
}

const sameCommit = (a: string, b: string) => a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

/**
 * The commits a release brings (newest first), given the commits built into
 * it (newest first) and the commit of the previous release. Without a
 * previous release, only the release's own commit. When the previous commit
 * is not among them (a shallow clone), all of them.
 */
export function commitsSince(commits: readonly ReleaseCommit[], previousSha: string | null): ReleaseCommit[] {
  if (!previousSha) return commits.slice(0, 1);
  const at = commits.findIndex((c) => sameCommit(c.sha, previousSha));
  return at === -1 ? [...commits] : commits.slice(0, at);
}
