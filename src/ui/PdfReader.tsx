import { ArrowsInSimple, ArrowsOutSimple, X } from '@phosphor-icons/react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { isDesktop } from '../data/bridge.ts';
import type { OpenPdf, ReaderMode } from '../state/pdfs.ts';

export type { OpenPdf } from '../state/pdfs.ts';

/** Narrower than this and a page of PDF is unreadable beside anything. */
export const MIN_READER = 320;
/** What the writing keeps when the reader is dragged wide. */
export const MIN_WRITING = 380;

/**
 * A PDF, read beside the page — or over it, when it wants the whole window.
 *
 * The viewer is the one already inside WebView2 (and Chromium, in the browser
 * build) — zoom, search, print, page navigation and thumbnails all come from
 * the engine and cost nothing to carry. Pointing an iframe at the file is the
 * whole implementation; the alternative was bundling pdf.js, which is about
 * half the size of this entire app.
 *
 * It used to take the place of the editor, under a button that promised to
 * open it "alongside": reading a source and writing about it meant closing
 * one to see the other, and losing your place in the PDF each time. Now it
 * sits in its own column beside the page, the divider drags, and the expand
 * button lays it over the writing for a proper read. The frame is the same
 * element in both, so switching never reloads it or loses the page you were
 * on.
 *
 * On desktop the main process widens the asset scope to the single file that
 * was picked, so the page can read that PDF and nothing else on the disk.
 */
export function PdfReader({
  file,
  mode,
  canSide,
  onMode,
  onClose,
  onResize,
  onResizeEnd,
}: {
  file: OpenPdf;
  mode: ReaderMode;
  /** False with no page open: there is nothing to sit beside. */
  canSide: boolean;
  onMode: (mode: ReaderMode) => void;
  onClose: () => void;
  /** The reading column's width while the divider is dragged. */
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
}) {
  // Without the thumbnail strip: in a column beside the page it took a
  // third of the width. The viewer's own menu still opens it.
  const source = useMemo(
    () => `${file.src ?? (isDesktop ? convertFileSrc(file.path) : file.path)}#navpanes=0`,
    [file.path, file.src],
  );
  const reader = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  // Escape leaves the full-window read for the page beside it — or closes
  // the reader, when there is no page to go back to. Beside the page it
  // does nothing: Escape belongs to the editor's own menus there.
  useEffect(() => {
    if (mode !== 'full') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest?.('.ProseMirror, input, textarea, .dialog')) return;
      event.stopPropagation();
      if (canSide) onMode('side');
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mode, canSide, onMode, onClose]);

  /** The divider: the reader's left edge, dragged. */
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const main = reader.current?.closest<HTMLElement>('.main');
    if (!main) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    setDragging(true);
    // The column follows the pointer, not the spring.
    main.classList.add('is-dragging-reader');
    const frame = main.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(main).paddingRight) || 0;
    const widthAt = (clientX: number) =>
      Math.round(Math.max(MIN_READER, Math.min(frame.right - inset - clientX, frame.width - MIN_WRITING)));
    let width = widthAt(event.clientX);
    const move = (moved: PointerEvent) => {
      width = widthAt(moved.clientX);
      onResize(width);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      setDragging(false);
      main.classList.remove('is-dragging-reader');
      onResizeEnd(width);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const full = mode === 'full' || !canSide;

  return (
    <div
      ref={reader}
      className={`reader${full ? ' is-full' : ' is-side'}${dragging ? ' is-dragging' : ''}`}
      role="region"
      aria-label={`PDF: ${file.name}`}
    >
      {!full && (
        <div
          className="reader-divider"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize the PDF"
          title="Drag to resize · double-click to reset"
          onPointerDown={startResize}
          onDoubleClick={() => onResizeEnd(0)}
        />
      )}
      <header className="reader-bar">
        <span className="reader-name" title={file.src ? file.name : file.path}>
          {file.name}
        </span>
        {canSide && (
          <button
            type="button"
            className="chrome-btn"
            aria-label={full ? 'Read beside the page' : 'Read in the whole window'}
            title={full ? 'Beside the page — Esc' : 'Whole window'}
            onClick={() => onMode(full ? 'side' : 'full')}
          >
            {full ? <ArrowsInSimple size={16} /> : <ArrowsOutSimple size={16} />}
          </button>
        )}
        <button type="button" className="chrome-btn" aria-label="Close the PDF" title="Close the PDF" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <iframe className="reader-frame" src={source} title={file.name} />
    </div>
  );
}
