/**
 * What the PDF reader remembers between launches: the PDFs read lately, how
 * wide the reading column was, and whether it sat beside the page or over it.
 *
 * A recent PDF is only a path and a name. Reopening one goes back through the
 * shell's `read_document`, which refuses any path that was never handed over
 * by the person — picked, opened from Explorer, or dropped on the window
 * (documents.rs) — so a list kept here cannot widen what the page can read.
 */

export interface OpenPdf {
  /** On desktop, the file. In the browser, only a name to show. */
  path: string;
  name: string;
  /**
   * A `blob:` address for a PDF that has no path the shell knows — picked in
   * the browser build, or dropped on the window. Revoked when it is closed.
   */
  src?: string;
}

export type ReaderMode = 'side' | 'full';

const RECENT = 'palmanote:recent-pdfs';
const WIDTH = 'palmanote:reader-width';
const MODE = 'palmanote:reader-mode';
const RECENT_LIMIT = 6;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

export function recentPdfs(): OpenPdf[] {
  const list = read<unknown>(RECENT, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is OpenPdf =>
      typeof entry === 'object' && entry !== null && typeof entry.path === 'string' && typeof entry.name === 'string',
  );
}

/** Most recent first. Only files with a real path are worth a second visit. */
export function rememberPdf(file: OpenPdf): void {
  if (file.src) return;
  const rest = recentPdfs().filter((entry) => entry.path !== file.path);
  write(RECENT, [{ path: file.path, name: file.name }, ...rest].slice(0, RECENT_LIMIT));
}

/** A recent PDF that has moved or gone. */
export function forgetPdf(path: string): void {
  write(
    RECENT,
    recentPdfs().filter((entry) => entry.path !== path),
  );
}

export function readerWidth(): number {
  const width = read<unknown>(WIDTH, 0);
  return typeof width === 'number' && width > 0 ? width : 0;
}

export function setReaderWidth(width: number): void {
  write(WIDTH, Math.round(width));
}

export function readerMode(): ReaderMode {
  return read<unknown>(MODE, 'side') === 'full' ? 'full' : 'side';
}

export function setReaderMode(mode: ReaderMode): void {
  write(MODE, mode);
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

/** A PDF the page was handed as bytes, readable without the shell. */
export function pdfFromFile(file: File): OpenPdf {
  return { path: file.name, name: file.name, src: URL.createObjectURL(file) };
}
