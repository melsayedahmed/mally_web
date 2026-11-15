/**
 * PDF financial report (A4, right-to-left).
 *
 * Arabic needs two things a PDF library doesn't do on its own:
 * - shaping (letter joining, lam-alef…): done by fontkit inside pdfkit when a
 *   whole run is laid out at once (`features` passed), with an embedded
 *   Arabic font (IBM Plex Sans Arabic, SIL Open Font License);
 * - bidirectional order: each line is split into right-to-left runs (Arabic)
 *   and left-to-right runs (numbers, dates, Latin text) which are placed in
 *   visual order by visualRuns() below, so "الشهادة رقم 12345 (البنك)"
 *   reads correctly.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { currencySymbol } from '@pfm/shared';
import { type CellValue, type ExportBundle, type ExportColumn, type ExportTable, formatMoney, tableTotals } from './export-data';

const BRAND = '#0a8168';
const BRAND_DARK = '#0e483d';
const BRAND_LIGHT = '#ecfdf7';
const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const ZEBRA = '#f8fafc';

const PAGE = { width: 595.28, height: 841.89, margin: 40 };
const CONTENT_W = PAGE.width - PAGE.margin * 2;

// ---------------------------------------------------------------- fonts

const FONT_FILES = { regular: 'IBMPlexSansArabic-Regular.ttf', bold: 'IBMPlexSansArabic-Bold.ttf' };

/** The fonts ship next to the bundled function (fonts/) or in apps/api/assets/fonts during development. */
function fontPath(file: string): string {
  const candidates = [`./fonts/${file}`, `../assets/fonts/${file}`, `../../assets/fonts/${file}`, `../../../assets/fonts/${file}`];
  for (const c of candidates) {
    const p = fileURLToPath(new URL(c, import.meta.url));
    if (existsSync(p)) return p;
  }
  throw new Error(`PDF font not found: ${file}`);
}

let fonts: { regular: Buffer; bold: Buffer } | null = null;
function loadFonts() {
  fonts ??= { regular: readFileSync(fontPath(FONT_FILES.regular)), bold: readFileSync(fontPath(FONT_FILES.bold)) };
  return fonts;
}

// ---------------------------------------------------------------- bidi

const ARABIC = /[\u0600-\u065F\u066A-\u06EF\u06FA-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR = /[A-Za-z0-9\u0660-\u0669\u06F0-\u06F9\u00C0-\u024F]/;
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };

export interface Run {
  rtl: boolean;
  text: string;
}

/**
 * Runs of one line in left-to-right drawing order. Base direction is RTL
 * when the line has Arabic letters. Neutral characters (spaces, punctuation)
 * between two LTR runs stay LTR ("1,250.50", "2026-10-01"); otherwise they
 * follow the base direction. Brackets inside RTL runs are mirrored.
 */
export function visualRuns(text: string): Run[] {
  const chars = [...text];
  if (!chars.some((c) => ARABIC.test(c))) return text ? [{ rtl: false, text }] : [];
  const dir: ('R' | 'L' | 'N')[] = chars.map((c) => (ARABIC.test(c) ? 'R' : LTR.test(c) ? 'L' : 'N'));
  for (let i = 0; i < dir.length; i++) {
    if (dir[i] !== 'N') continue;
    let j = i;
    while (j < dir.length && dir[j] === 'N') j++;
    const d = i > 0 && j < dir.length && dir[i - 1] === 'L' && dir[j] === 'L' ? 'L' : 'R';
    for (let k = i; k < j; k++) dir[k] = d;
    i = j - 1;
  }
  const runs: Run[] = [];
  chars.forEach((c, i) => {
    const rtl = dir[i] === 'R';
    const last = runs[runs.length - 1];
    if (last && last.rtl === rtl) last.text += c;
    else runs.push({ rtl, text: c });
  });
  for (const r of runs) if (r.rtl) r.text = r.text.replace(/[()[\]{}<>]/g, (b) => MIRROR[b] ?? b);
  return runs.reverse();
}

// ---------------------------------------------------------------- drawing helpers

type Doc = PDFKit.PDFDocument;
type Align = 'right' | 'left' | 'center';

interface TextStyle {
  size: number;
  bold?: boolean;
  color?: string;
  align?: Align;
}

const OPTS = { lineBreak: false, features: [] } as unknown as PDFKit.Mixins.TextOptions;

function width(doc: Doc, s: string): number {
  return visualRuns(s).reduce((w, r) => w + doc.widthOfString(r.text, OPTS), 0);
}

/** One line of text in a box, shaped and ordered; shortened with "…" if it doesn't fit. */
function line(doc: Doc, raw: string, x: number, y: number, w: number, style: TextStyle): void {
  doc.font(style.bold ? 'bold' : 'regular').fontSize(style.size).fillColor(style.color ?? INK);
  let s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return;
  if (width(doc, s) > w) {
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (width(doc, `${s.slice(0, mid)}…`) <= w) lo = mid;
      else hi = mid - 1;
    }
    s = `${s.slice(0, lo).trimEnd()}…`;
  }
  const runs = visualRuns(s);
  const widths = runs.map((r) => doc.widthOfString(r.text, OPTS));
  const total = widths.reduce((a, b) => a + b, 0);
  const align = style.align ?? 'right';
  let cx = align === 'right' ? x + w - total : align === 'center' ? x + (w - total) / 2 : x;
  runs.forEach((r, i) => {
    doc.text(r.text, cx, y, OPTS);
    cx += widths[i]!;
  });
}


/** Text reads from the right; amounts line up on the left (their end in RTL); dates and small numbers are centred. */
const alignOf = (t: ExportColumn['type']): Align => (t === 'text' ? 'right' : t === 'money' ? 'left' : 'center');

function cellText(v: CellValue, type: ExportColumn['type']): string {
  if (v === null || v === '') return '—';
  if (type === 'money') return formatMoney(String(v));
  if (type === 'percent') return `${v}%`;
  return String(v);
}

// ---------------------------------------------------------------- report

export async function exportPdf(bundle: ExportBundle): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const f = loadFonts();
  // `font` avoids loading the built-in Helvetica metrics files (not shipped with the bundled function).
  const doc = new PDFDocument({
    size: 'A4',
    margin: PAGE.margin,
    bufferPages: true,
    font: f.regular as unknown as string,
    info: { Title: 'التقرير المالي', Author: bundle.owner.name, Creator: 'نظام إدارة الأموال الشخصية' },
  });
  doc.registerFont('regular', f.regular);
  doc.registerFont('bold', f.bold);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = PAGE.margin;
  const bottom = PAGE.height - PAGE.margin - 24;
  let y = PAGE.margin;

  const newPage = () => {
    doc.addPage();
    y = PAGE.margin + 18;
  };
  const ensure = (h: number) => {
    if (y + h > bottom) newPage();
  };

  // ---------------- cover / summary
  doc.rect(0, 0, PAGE.width, 150).fill(BRAND_DARK);
  line(doc, 'التقرير المالي', left, 46, CONTENT_W, { size: 28, bold: true, color: '#ffffff' });
  line(doc, bundle.range.label, left, 92, CONTENT_W, { size: 13, color: '#a6eed6' });
  y = 172;
  const info: [string, string][] = [
    ['الاسم', bundle.owner.name],
    ['البريد الإلكتروني', bundle.owner.email],
    ['تاريخ التقرير', bundle.generatedAt],
    ['العملة', 'جنيه مصري (EGP)'],
  ];
  for (const [k, v] of info) {
    line(doc, k, left + CONTENT_W - 120, y, 120, { size: 10, color: MUTED });
    line(doc, v, left, y, CONTENT_W - 130, { size: 10.5, bold: true });
    y += 18;
  }
  y += 10;

  // The summary's 'contents' block is for the workbook; every PDF section shows its own count and total.
  const [flow, position] = bundle.summary;
  const tiles = [...(flow?.lines.filter((l) => l.type === 'money') ?? []), ...(position?.lines.filter((l) => l.emphasis || /الالتزامات/.test(l.label)) ?? [])];
  const tileW = (CONTENT_W - 12) / 2;
  const tileH = 58;
  tiles.forEach((t, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = left + CONTENT_W - tileW - col * (tileW + 12);
    const ty = y + row * (tileH + 10);
    doc.roundedRect(tx, ty, tileW, tileH, 8).fill(t.emphasis ? BRAND_LIGHT : ZEBRA);
    doc.roundedRect(tx, ty, tileW, tileH, 8).lineWidth(0.6).stroke(t.emphasis ? '#a6eed6' : LINE);
    line(doc, t.label, tx + 12, ty + 10, tileW - 24, { size: 9.5, color: MUTED });
    line(doc, `${formatMoney(String(t.value))} ${currencySymbol()}`, tx + 12, ty + 28, tileW - 24, { size: 15, bold: true, color: String(t.value).startsWith('-') ? '#be123c' : INK });
  });
  y += Math.ceil(tiles.length / 2) * (tileH + 10) + 8;

  const summaryBlock = (title: string, lines: { label: string; value: string; note?: string; emphasis?: boolean }[]) => {
    ensure(30 + lines.length * 20);
    line(doc, title, left, y, CONTENT_W, { size: 12, bold: true, color: BRAND });
    y += 22;
    for (const l of lines) {
      ensure(20);
      if (l.emphasis) doc.rect(left, y - 3, CONTENT_W, 19).fill(BRAND_LIGHT);
      line(doc, l.label, left + CONTENT_W * 0.45, y, CONTENT_W * 0.55, { size: 10, bold: l.emphasis });
      line(doc, l.value, left, y, CONTENT_W * 0.42, { size: 10, bold: l.emphasis, align: 'left' });
      y += 15;
      if (l.note) {
        line(doc, l.note, left + CONTENT_W * 0.45, y - 1, CONTENT_W * 0.55, { size: 8, color: MUTED });
        y += 11;
      }
      doc.moveTo(left, y + 2).lineTo(left + CONTENT_W, y + 2).lineWidth(0.4).stroke(LINE);
      y += 5;
    }
    y += 12;
  };
  if (position) summaryBlock(position.title, position.lines.map((l) => ({ label: l.label, value: `${formatMoney(String(l.value))} ${currencySymbol()}`, note: l.note, emphasis: l.emphasis })));
  // Each other currency's own figures (never added to the account currency's above).
  for (const section of bundle.summary.filter((x) => x.currency)) {
    summaryBlock(
      section.title,
      section.lines.map((l) => ({ label: l.label, value: l.type === 'money' ? `${formatMoney(String(l.value))} ${currencySymbol({ currency: l.currency ?? section.currency! })}` : String(l.value), note: l.note, emphasis: l.emphasis })),
    );
  }

  // ---------------- sections (start on their own page after the summary)
  if (bundle.tables.length) newPage();
  for (const table of bundle.tables) drawTable(table);

  function drawTable(table: ExportTable) {
    const cols = table.columns.filter((c) => c.pdf);
    const weight = cols.reduce((s, c) => s + c.pdf!, 0);
    const widths = cols.map((c) => (c.pdf! / weight) * CONTENT_W);
    const rowH = 18;
    if (y > PAGE.margin + 40) ensure(120);
    // Section heading
    doc.rect(left + CONTENT_W - 4, y, 4, 20).fill(BRAND);
    line(doc, table.title, left, y + 1, CONTENT_W - 12, { size: 14, bold: true });
    const countText = `${table.rows.length} سجل`;
    line(doc, countText, left, y + 4, 150, { size: 9.5, color: MUTED, align: 'left' });
    y += 30;
    if (table.rows.length === 0) {
      line(doc, 'لا توجد بيانات في هذه الفترة.', left, y, CONTENT_W, { size: 10, color: MUTED });
      y += 30;
      return;
    }
    const header = () => {
      doc.rect(left, y, CONTENT_W, rowH + 2).fill(BRAND);
      let x = left + CONTENT_W;
      cols.forEach((c, i) => {
        x -= widths[i]!;
        line(doc, c.label, x + 4, y + 5, widths[i]! - 8, { size: 8.5, bold: true, color: '#ffffff', align: alignOf(c.type) });
      });
      y += rowH + 2;
    };
    header();
    table.rows.forEach((r, n) => {
      if (y + rowH > bottom) {
        newPage();
        line(doc, `${table.title} (تابع)`, left, y, CONTENT_W, { size: 10, bold: true, color: MUTED });
        y += 18;
        header();
      }
      if (n % 2 === 1) doc.rect(left, y, CONTENT_W, rowH).fill(ZEBRA);
      let x = left + CONTENT_W;
      cols.forEach((c, i) => {
        x -= widths[i]!;
        line(doc, cellText(r[c.key] ?? null, c.type), x + 4, y + 4.5, widths[i]! - 8, { size: 8.5, align: alignOf(c.type) });
      });
      y += rowH;
    });
    doc.moveTo(left, y).lineTo(left + CONTENT_W, y).lineWidth(0.6).stroke(LINE);
    if (table.sumColumn && cols.some((c) => c.key === table.sumColumn)) {
      // One total row per currency (amounts of two currencies are never added).
      for (const { currency, total } of tableTotals(table)) {
        ensure(rowH + 4);
        doc.rect(left, y, CONTENT_W, rowH + 2).fill(BRAND_LIGHT);
        let x = left + CONTENT_W;
        cols.forEach((c, i) => {
          x -= widths[i]!;
          if (i === 0) line(doc, currency ? `الإجمالي (${currency})` : 'الإجمالي', x + 4, y + 5, widths[i]! - 8, { size: 9, bold: true });
          if (c.key === table.sumColumn) line(doc, formatMoney(total), x + 4, y + 5, widths[i]! - 8, { size: 9, bold: true, align: 'left' });
        });
        y += rowH + 2;
      }
    }
    if (table.note) {
      ensure(16);
      y += 4;
      line(doc, table.note, left, y, CONTENT_W, { size: 8, color: MUTED });
      y += 12;
    }
    y += 22;
  }

  // ---------------- page header / footer
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const pageNo = i - range.start + 1;
    if (pageNo > 1) {
      line(doc, `التقرير المالي — ${bundle.range.label}`, left, PAGE.margin - 18, CONTENT_W, { size: 8, color: MUTED });
      doc.moveTo(left, PAGE.margin - 4).lineTo(left + CONTENT_W, PAGE.margin - 4).lineWidth(0.4).stroke(LINE);
    }
    const fy = PAGE.height - PAGE.margin + 4;
    doc.moveTo(left, fy - 6).lineTo(left + CONTENT_W, fy - 6).lineWidth(0.4).stroke(LINE);
    line(doc, `صفحة ${pageNo} من ${range.count}`, left, fy, CONTENT_W, { size: 8, color: MUTED });
    line(doc, `${bundle.owner.name} — ${bundle.generatedAt}`, left, fy, CONTENT_W, { size: 8, color: MUTED, align: 'left' });
  }
  doc.end();
  return done;
}

