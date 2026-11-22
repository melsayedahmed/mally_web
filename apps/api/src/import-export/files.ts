/**
 * Reading uploaded spreadsheets (.xlsx, .xls, .csv) into plain string rows.
 *
 * - The file type must match both the extension and the file's content
 *   (zip container for .xlsx, OLE2 for .xls, text for .csv).
 * - Formulas are never evaluated: the value Excel last saved is read.
 * - Date-formatted cells become "YYYY-MM-DD" (calendar arithmetic, no
 *   timezone); numbers become plain decimal strings; percentages are read as
 *   the percent value (27% → "27"). Everything else is trimmed text.
 * - CSV is decoded as UTF-8 (with or without BOM) or, when it is not valid
 *   UTF-8, as Windows-1256 (Arabic Excel's legacy encoding). CSV values are
 *   never auto-converted (so "01/10/2026" stays text and is read day-first).
 */
import { createHash } from 'node:crypto';
import { IMPORT_LIMITS, type ImportFileInfo, type ImportFileType, type ImportSheet, detectDataset, importFileType, isTemplateExampleRow } from '@pfm/shared';
import type { WorkBook } from 'xlsx';
import { HttpError } from '../lib/errors';

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message, { file: message });

export const FILE_TYPE_LABEL: Record<ImportFileType, string> = { xlsx: 'Excel (.xlsx)', xls: 'Excel 97-2003 (.xls)', csv: 'CSV' };

function startsWith(buf: Buffer, bytes: number[]): boolean {
  return bytes.every((b, i) => buf[i] === b);
}
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Checks the type, size and content signature; returns the file's type. */
export function checkFile(buf: Buffer, fileName: string): ImportFileType {
  const type = importFileType(fileName);
  if (!type) throw bad('نوع الملف غير مدعوم. الأنواع المدعومة: ‎.xlsx و ‎.xls و ‎.csv');
  if (buf.length === 0) throw bad('الملف فارغ');
  if (buf.length > IMPORT_LIMITS.maxFileSize) {
    throw new HttpError(413, 'VALIDATION_ERROR', `حجم الملف أكبر من الحد المسموح (${IMPORT_LIMITS.maxFileSize / 1024 / 1024} ميجابايت)`);
  }
  const zip = startsWith(buf, ZIP);
  const ole = startsWith(buf, OLE2);
  const mismatch = 'محتوى الملف لا يطابق امتداده. احفظ الملف من جديد بالصيغة الصحيحة ثم ارفعه.';
  // A password-protected .xlsx is an OLE2 container (it is reported as protected when read).
  if (type === 'xlsx' && !zip && !ole) throw bad(mismatch);
  // Some programs save a modern workbook with an .xls name; both containers are read.
  if (type === 'xls' && !ole && !zip) throw bad(mismatch);
  if (type === 'csv' && (zip || ole || buf.subarray(0, 8192).includes(0))) throw bad(mismatch);
  return type;
}

function decodeText(buf: Buffer): string {
  const body = startsWith(buf, [0xef, 0xbb, 0xbf]) ? buf.subarray(3) : buf;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return new TextDecoder('windows-1256').decode(body);
  }
}

/** A JS number from a spreadsheet as an exact-looking decimal string (no float noise). */
export function numberToText(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
  const s = n.toPrecision(15);
  if (s.includes('e')) return String(n);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

interface Cell {
  t?: string;
  v?: unknown;
  z?: string | number;
  w?: string;
}

export interface ReadResult {
  file: ImportFileInfo;
  sheets: ImportSheet[];
}

/**
 * The name shown in history and reports: the base name only (no folders such
 * as "../../"), without control or direction characters, at most 255 chars.
 * It is never used as a path on disk.
 */
export function safeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return clean.slice(0, 255) || 'file';
}

/** Largest total size an .xlsx archive may unpack to (protects against "zip bombs"). */
export const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;

/** Sum of the uncompressed sizes an xlsx (zip) declares, read from its central directory without unpacking. */
async function unpackedSize(buf: Buffer): Promise<number> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buf, { checkCRC32: false });
  let total = 0;
  zip.forEach((_path, entry) => {
    total += (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  });
  return total;
}

export async function readSpreadsheet(buf: Buffer, rawFileName: string): Promise<ReadResult> {
  const fileName = safeFileName(rawFileName);
  const type = checkFile(buf, fileName);
  if (startsWith(buf, ZIP)) {
    let size = Infinity;
    try {
      size = await unpackedSize(buf);
    } catch {
      throw bad('تعذرت قراءة الملف. قد يكون تالفاً أو ليس جدول بيانات صالحاً.');
    }
    if (size > MAX_UNPACKED_BYTES) throw bad('محتوى الملف بعد فك الضغط أكبر من المسموح. احفظ الملف بحجم أصغر ثم ارفعه.');
  }
  const XLSX = await import('xlsx');
  let wb: WorkBook;
  try {
    wb =
      type === 'csv'
        ? XLSX.read(decodeText(buf), { type: 'string', raw: true, dense: true })
        : XLSX.read(buf, { type: 'buffer', dense: true, cellNF: true, cellDates: false, cellFormula: false, cellHTML: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (startsWith(buf, OLE2) && /password|encrypt/i.test(msg)) throw bad('الملف محمي بكلمة مرور. احفظه بدون حماية ثم ارفعه.');
    throw bad('تعذرت قراءة الملف. قد يكون تالفاً أو ليس جدول بيانات صالحاً.');
  }
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);

  const text = (cell: Cell | undefined): string => {
    if (!cell || cell.v === undefined || cell.v === null || cell.t === 'e' || cell.t === 'z') return '';
    if (cell.t === 'n' && typeof cell.v === 'number') {
      const fmt = typeof cell.z === 'string' ? cell.z : '';
      if (fmt && XLSX.SSF.is_date(fmt)) {
        const d = XLSX.SSF.parse_date_code(cell.v, { date1904 });
        if (d && d.y >= 1900) return `${String(d.y).padStart(4, '0')}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
      }
      if (fmt.includes('%')) return numberToText(cell.v * 100);
      return numberToText(cell.v);
    }
    if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
    if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10);
    return String(cell.v).replace(/\r\n?/g, '\n').trim();
  };

  const sheets: ImportSheet[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws?.['!ref']) continue;
    const data = (ws as unknown as { '!data'?: (Cell[] | undefined)[] })['!data'] ?? [];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const lastCol = Math.min(range.e.c, IMPORT_LIMITS.maxColumns - 1);
    const rowText = (r: number) => Array.from({ length: lastCol + 1 }, (_, c) => text(data[r]?.[c]).slice(0, IMPORT_LIMITS.maxCellLength));

    // Header: the first of the first 20 rows with at least two filled cells (or one, for a single-column sheet).
    let headerRow = -1;
    for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 19); r++) {
      const filled = rowText(r).filter(Boolean).length;
      if (filled >= Math.min(2, lastCol + 1)) {
        headerRow = r;
        break;
      }
    }
    if (headerRow === -1) continue;
    const headerCells = rowText(headerRow);
    const width = headerCells.reduce((w, h, i) => (h ? i + 1 : w), 0);
    const headers = headerCells.slice(0, width).map((h, i) => h.replace(/\s+/g, ' ') || `عمود ${i + 1}`);

    const rows: ImportSheet['rows'] = [];
    let tooManyRows = false;
    let exampleRow: number | null = null;
    for (let r = headerRow + 1; r <= range.e.r; r++) {
      const cells = rowText(r).slice(0, width);
      if (!cells.some(Boolean)) continue;
      // The template's example (its first row), left as downloaded: not data.
      if (rows.length === 0 && exampleRow === null && isTemplateExampleRow(headers, cells)) {
        exampleRow = r + 1;
        continue;
      }
      if (rows.length === IMPORT_LIMITS.maxRows) {
        tooManyRows = true;
        break;
      }
      rows.push({ row: r + 1, cells });
    }
    sheets.push({ name, headerRow: headerRow + 1, headers, rows, suggestedDataset: detectDataset(name, headers), tooManyRows, exampleRow });
  }
  if (sheets.length === 0) throw bad('لم يتم العثور على بيانات في الملف. تأكد أن الصف الأول يحتوي على أسماء الأعمدة.');
  // The template's data sheet with only its example (its other sheets — lists, instructions — are not data).
  if (sheets.some((s) => s.exampleRow && s.rows.length === 0)) throw bad('الملف يحتوي على صف المثال فقط. اكتب بياناتك تحت المثال أو مكانه ثم ارفع الملف.');
  if (sheets.every((s) => s.rows.length === 0)) throw bad('الملف يحتوي على أسماء الأعمدة فقط بدون أي صفوف بيانات.');

  return {
    file: { name: fileName, type, size: buf.length, hash: createHash('sha256').update(buf).digest('hex') },
    sheets,
  };
}
