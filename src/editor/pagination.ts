import { Extension, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

/**
 * Page view's page breaks, moved rather than drawn over.
 *
 * Page view used to only paint a band where each 11-inch page ends, and the
 * text ran straight through it, so a line could sit right on the cut. This
 * pushes whatever would cross a cut down to the top margin of the next page,
 * the way Word lays out Print Layout:
 *
 * - a paragraph (any textblock, at any depth) breaks between its lines: a
 *   block-level spacer is put inline at the start of the first line that
 *   would cross, so the lines above it stay where they were;
 * - anything that cannot be split (an image, a table, a gallery, a scene
 *   break) moves down whole, unless it is taller than a page, in which case
 *   it is left to run across the cut as before.
 *
 * Spacers are decorations, so nothing reaches the document, the exports or
 * the clipboard. They are worked out against the layout *without* spacers:
 * each pass takes the old ones out, measures, and puts new ones in, in the
 * same task, so nothing paints in between.
 */

type Spacer = { pos: number; height: number; block: boolean };

type PaginationState = { decorations: DecorationSet; spacers: Spacer[] };

type Meta = { spacers: Spacer[] };

const paginationKey = new PluginKey<PaginationState>('palmanotePagination');

/** CSS pixels to the inch. */
const INCH = 96;

/** Nodes moved whole. Everything else either holds text or holds blocks. */
function isUnit(node: PMNode): boolean {
  return node.isAtom || node.isLeaf || node.type.name === 'table';
}

function decorationsFor(state: EditorState, spacers: Spacer[]): DecorationSet {
  if (spacers.length === 0) return DecorationSet.empty;
  return DecorationSet.create(
    state.doc,
    spacers.map(({ pos, height, block }) =>
      Decoration.widget(
        pos,
        () => {
          const element = document.createElement(block ? 'div' : 'span');
          element.className = 'page-spacer';
          element.contentEditable = 'false';
          element.setAttribute('aria-hidden', 'true');
          element.style.height = `${height}px`;
          return element;
        },
        // Before the caret at this position, and keyed on the height so a
        // changed spacer is redrawn rather than reused.
        { side: -1, ignoreSelection: true, key: `page-spacer:${block}:${height}` },
      ),
    ),
  );
}

function sameSpacers(a: Spacer[], b: Spacer[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => {
      const t = b[i];
      return t !== undefined && s.pos === t.pos && s.block === t.block && Math.abs(s.height - t.height) < 0.5;
    })
  );
}

function inches(value: string, fallback: number): number {
  const match = /^\s*([\d.]+)\s*(in|px)?\s*$/.exec(value);
  if (!match) return fallback;
  const n = parseFloat(match[1] ?? '');
  return match[2] === 'px' ? n : n * INCH;
}

/** Room left either side of the page when it is scaled down to fit. */
const DESK_GUTTER = 24;
/** Smaller than this and the page is unreadable; scroll sideways instead. */
const MIN_ZOOM = 0.4;

/** The sheet's own zoom, as the engine applies it to its client rects. */
export function zoomOf(element: HTMLElement): number {
  const z = (element as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
  return typeof z === 'number' && z > 0 ? z : 1;
}

interface Geometry {
  /** The sheet's top, in client pixels. */
  origin: number;
  /** Client pixels per CSS pixel inside the sheet. */
  zoom: number;
  pageLength: number;
  margin: number;
  contentHeight: number;
}

function geometryOf(sheet: HTMLElement): Geometry | null {
  const style = getComputedStyle(sheet);
  const pageLength = inches(style.getPropertyValue('--page-length'), 11 * INCH);
  const margin = parseFloat(style.paddingTop) || INCH;
  const contentHeight = pageLength - 2 * margin;
  if (contentHeight <= 0) return null;
  return { origin: sheet.getBoundingClientRect().top, zoom: zoomOf(sheet), pageLength, margin, contentHeight };
}

/**
 * Where the breaks fall, measured on a layout that has none.
 *
 * Everything is worked in the sheet's own CSS pixels — the page is scaled
 * down to fit a narrow window, and its client rects come back scaled with it.
 */
function measure(view: EditorView, sheet: HTMLElement): Spacer[] {
  const g = geometryOf(sheet);
  if (!g) return [];
  const { pageLength, margin, contentHeight, zoom } = g;
  /** A client y as a distance down the sheet, in the sheet's pixels. */
  const local = (clientY: number) => (clientY - g.origin) / zoom;

  /** The page that sheet offset `y` falls on. */
  const page = (y: number) => Math.max(0, Math.floor(y / pageLength));
  const contentBottom = (k: number) => k * pageLength + pageLength - margin;
  const nextContentTop = (k: number) => (k + 1) * pageLength + margin;

  const spacers: Spacer[] = [];
  // How far everything has moved down so far, on top of the measured layout.
  let shift = 0;

  const textblock = (node: PMNode, pos: number, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    if (rect.height === 0) return;
    const top = local(rect.top) + shift;
    const bottom = local(rect.bottom) + shift;
    // Most blocks sit wholly inside one page. Their box says so without
    // asking where any of their lines are, which is the expensive part.
    if (bottom <= contentBottom(page(top))) return;

    const style = getComputedStyle(element);
    const lineHeight = parseFloat(style.lineHeight);
    const start = pos + 1;
    const end = pos + 1 + node.content.size;

    /** The line box around position `p`, as laid out without spacers. */
    const line = (p: number) => {
      const c = view.coordsAtPos(p, 1);
      const glyphTop = local(c.top);
      const glyphBottom = local(c.bottom);
      const lead = Number.isFinite(lineHeight) ? Math.max(0, (lineHeight - (glyphBottom - glyphTop)) / 2) : 0;
      return { top: glyphTop - lead, bottom: glyphBottom + lead };
    };

    // An empty paragraph has no text to measure; its own box is its line.
    if (node.content.size === 0) {
      const lineTop = top + parseFloat(style.paddingTop);
      const k = page(lineTop);
      if (bottom - parseFloat(style.paddingBottom) > contentBottom(k)) {
        const height = nextContentTop(k) - lineTop;
        spacers.push({ pos: start, height, block: false });
        shift += height;
      }
      return;
    }

    let from = start;
    // A paragraph longer than a page crosses more than one cut, so this
    // repeats; every pass moves at least one line onto the next page.
    for (let guard = 0; guard < 1000 && from <= end; guard++) {
      const k = page(line(from).top + shift);
      const cut = contentBottom(k);
      // Line bottoms only go down through a paragraph, so the first line to
      // reach past this page's cut can be bisected for.
      if (line(end).bottom + shift <= cut) return;
      let lo = from;
      let hi = end;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (line(mid).bottom + shift > cut) hi = mid;
        else lo = mid + 1;
      }
      const lineTop = line(lo).top + shift;
      const height = nextContentTop(k) - lineTop;
      if (height <= 0) {
        // Already past this page; look again from the page it is on.
        if (lo === from) return;
        from = lo;
        continue;
      }
      spacers.push({ pos: lo, height, block: false });
      shift += height;
      from = lo;
    }
  };

  const unit = (element: HTMLElement, pos: number) => {
    const rect = element.getBoundingClientRect();
    const tall = rect.height / zoom;
    if (tall === 0 || tall > contentHeight) return;
    const top = local(rect.top) + shift;
    const k = page(top);
    if (top + tall <= contentBottom(k)) return;
    const height = nextContentTop(k) - top;
    if (height <= 0) return;
    // A block spacer sits between this and the block before it, which
    // separates their collapsed margins: the smaller one comes back.
    const marginTop = parseFloat(getComputedStyle(element).marginTop) || 0;
    const previous = element.previousElementSibling;
    const marginBottom = previous ? parseFloat(getComputedStyle(previous).marginBottom) || 0 : 0;
    spacers.push({ pos, height, block: true });
    shift += height + Math.max(0, Math.min(marginTop, marginBottom));
  };

  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) {
      const element = view.nodeDOM(pos);
      if (element instanceof HTMLElement) textblock(node, pos, element);
      return false;
    }
    if (isUnit(node)) {
      const element = view.nodeDOM(pos);
      if (element instanceof HTMLElement) unit(element, pos);
      return false;
    }
    return true;
  });

  return spacers.map((s) => ({ ...s, height: Math.round(s.height * 100) / 100 }));
}

/**
 * Scales the page down when the window is narrower than the paper, the way
 * Word zooms to page width. Squeezing it instead — what page view used to do —
 * kept the inch margins and wrapped the text to a third of a page, so the
 * lines on screen had nothing to do with the lines on paper.
 */
function fit(sheet: HTMLElement): void {
  const desk = sheet.parentElement;
  if (!desk) return;
  const pageWidth = inches(getComputedStyle(sheet).getPropertyValue('--page-width'), 8.5 * INCH);
  const room = desk.clientWidth - 2 * DESK_GUTTER;
  const zoom = Math.max(MIN_ZOOM, Math.min(1, room / pageWidth));
  const next = zoom >= 0.999 ? '' : zoom.toFixed(3);
  if (sheet.style.zoom !== next) sheet.style.zoom = next;
}

/** Every page drawn whole, the last one included, the way paper comes. */
function countPages(sheet: HTMLElement): void {
  const g = geometryOf(sheet);
  if (!g) return;
  let bottom = 0;
  for (const child of sheet.children) {
    if (!(child instanceof HTMLElement) || getComputedStyle(child).position === 'absolute') continue;
    bottom = Math.max(bottom, (child.getBoundingClientRect().bottom - g.origin) / g.zoom);
  }
  const pages = String(Math.max(1, Math.ceil((bottom + g.margin - 1) / g.pageLength)));
  if (sheet.style.getPropertyValue('--page-count') !== pages) sheet.style.setProperty('--page-count', pages);
}

/** Page view on or off, per editor view. */
const wanted = new WeakMap<EditorView, boolean>();

class PaginationView {
  private frame: number | null = null;
  private readonly observer: ResizeObserver;
  /**
   * Found on first use rather than in the constructor: Tiptap builds the
   * editor before it puts it in the page, so there is no sheet around it yet.
   */
  private sheet: HTMLElement | null = null;

  /**
   * On the view, not in the editor state: opening another page swaps in a
   * fresh state (or a stashed one), and a flag kept there went back to off
   * every time — the sheet stayed drawn as paper while the text ran straight
   * through the page ends.
   */
  private enabled: boolean;

  constructor(private readonly view: EditorView) {
    // A plugin view is rebuilt when the plugins are reconfigured; the
    // choice outlives it.
    this.enabled = wanted.get(view) ?? false;
    this.observer = new ResizeObserver(() => this.schedule());
    this.observer.observe(view.dom);
    void document.fonts?.ready.then(() => this.schedule());
    this.schedule();
  }

  private sheetOf(): HTMLElement | null {
    const sheet = this.view.dom.closest<HTMLElement>('.sheet');
    if (sheet === this.sheet) return sheet;
    this.detach();
    this.sheet = sheet;
    if (sheet) {
      // The window, the sidebar or the notes rail changing the room the page
      // has, which is what its zoom is worked out from.
      if (sheet.parentElement) this.observer.observe(sheet.parentElement);
      // The sheet's width and padding spring when page view turns on.
      sheet.addEventListener('transitionend', this.schedule);
    }
    return sheet;
  }

  private detach() {
    const { sheet } = this;
    if (!sheet) return;
    if (sheet.parentElement) this.observer.unobserve(sheet.parentElement);
    sheet.removeEventListener('transitionend', this.schedule);
    sheet.style.zoom = '';
    sheet.style.removeProperty('--page-count');
  }

  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.schedule();
  }

  update(view: EditorView, previous: EditorState) {
    if (view.state.doc !== previous.doc) this.schedule();
  }

  schedule = () => {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.run();
    });
  };

  private run() {
    const { view } = this;
    const state = paginationKey.getState(view.state);
    const sheet = this.sheetOf();
    if (!state || !sheet) return;
    if (!this.enabled) {
      sheet.style.zoom = '';
      sheet.style.removeProperty('--page-count');
      if (state.spacers.length) this.set([]);
      return;
    }
    const host = findScroller(sheet.parentElement);
    const scrollTop = host?.scrollTop;
    fit(sheet);
    // Measured with the spacers taken out of the layout by a class rather
    // than by two transactions: typing used to redraw every break twice a
    // keystroke just to look at the page without them.
    sheet.classList.add('is-measuring-pages');
    let next: Spacer[];
    try {
      next = measure(view, sheet);
    } finally {
      sheet.classList.remove('is-measuring-pages');
    }
    if (!sameSpacers(state.spacers, next)) this.set(next);
    countPages(sheet);
    if (host && scrollTop !== undefined && host.scrollTop !== scrollTop) host.scrollTop = scrollTop;
  }

  private set(spacers: Spacer[]) {
    const meta: Meta = { spacers };
    this.view.dispatch(this.view.state.tr.setMeta(paginationKey, meta).setMeta('addToHistory', false));
  }

  destroy() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.detach();
  }
}

function findScroller(from: HTMLElement | null): HTMLElement | null {
  for (let element = from; element; element = element.parentElement) {
    const overflow = getComputedStyle(element).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight) {
      return element;
    }
  }
  return null;
}

const views = new WeakMap<EditorView, PaginationView>();

export const Pagination = Extension.create({
  name: 'palmanotePagination',

  addProseMirrorPlugins() {
    return [
      new Plugin<PaginationState>({
        key: paginationKey,
        state: {
          init: () => ({ decorations: DecorationSet.empty, spacers: [] }),
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(paginationKey) as Meta | undefined;
            if (meta) {
              return { spacers: meta.spacers, decorations: decorationsFor(state, meta.spacers) };
            }
            if (!tr.docChanged) return value;
            // Until the next measurement, the old breaks ride along with the
            // text they were in front of.
            const spacers = value.spacers
              .map((s) => ({ ...s, pos: tr.mapping.map(s.pos, -1) }))
              .filter((s) => s.pos <= state.doc.content.size);
            return { spacers, decorations: value.decorations.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations: (state) => paginationKey.getState(state)?.decorations,
        },
        view: (view) => {
          const paginated = new PaginationView(view);
          views.set(view, paginated);
          return paginated;
        },
      }),
    ];
  },
});

/** Page view on or off, for this editor. */
export function setPagination(editor: Editor, enabled: boolean) {
  if (editor.isDestroyed) return;
  wanted.set(editor.view, enabled);
  views.get(editor.view)?.setEnabled(enabled);
}

/** Lays the breaks out again — after the paper changes, say. */
export function repaginate(editor: Editor) {
  if (editor.isDestroyed) return;
  views.get(editor.view)?.schedule();
}
