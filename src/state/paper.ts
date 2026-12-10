import { useEffect, useState } from 'react';

/**
 * The sheet a page is set on — one choice that page view, the .docx and the
 * PDF all follow, so what is drawn on screen is what comes out of the printer.
 *
 * Before this there were three answers: page view drew US Letter, the .docx
 * came out A4 (the `docx` library's default), and the PDF was whatever
 * WebView2 defaults to, with its own margins. A4 is the default because it is
 * the paper nearly everywhere outside North America.
 */

export type Paper = 'a4' | 'letter';

export interface PaperSize {
  label: string;
  /** Inches, which is what WebView2's print settings take. */
  width: number;
  height: number;
}

export const PAPERS: Record<Paper, PaperSize> = {
  a4: { label: 'A4', width: 210 / 25.4, height: 297 / 25.4 },
  letter: { label: 'Letter', width: 8.5, height: 11 },
};

/** Word's default, on every side, on screen and on paper. */
export const MARGIN_INCHES = 1;

const KEY = 'palmanote:paper';

function read(): Paper {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'letter' || stored === 'a4' ? stored : 'a4';
  } catch {
    return 'a4';
  }
}

let current: Paper = read();
const listeners = new Set<() => void>();

export function paper(): Paper {
  return current;
}

export function paperSize(): PaperSize {
  return PAPERS[current];
}

export function setPaper(next: Paper): void {
  if (next === current) return;
  current = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Still switched for this session.
  }
  for (const listener of listeners) listener();
}

export function usePaper(): [Paper, (next: Paper) => void] {
  const [value, setValue] = useState(current);
  useEffect(() => {
    const refresh = () => setValue(current);
    listeners.add(refresh);
    return () => {
      listeners.delete(refresh);
    };
  }, []);
  return [value, setPaper];
}
