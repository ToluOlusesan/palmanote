/**
 * ProseMirror JSON to .docx, via the `docx` package, in process.
 *
 * Everything here leans on Word's *named styles*. Headings are Heading 1/2/3,
 * body is Normal, lists are ListParagraph attached to real numbering
 * definitions. Nothing bakes "24pt bold centred" into a run. That is what
 * gives Word's navigation pane and Google Docs' outline their structure, and
 * what lets an editor restyle a whole manuscript in one action.
 *
 * The two presets share this file and differ only in style definitions and
 * section properties — same JSON in, same structure out.
 */

import {
  AlignmentType,
  type IRunOptions,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ExternalHyperlink,
  ImageRun,
  LevelFormat,
  PageBreak,
  PageNumber,
  Packer,
  Paragraph,
  BorderStyle,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
  convertInchesToTwip,
} from 'docx';

import { MARGIN_INCHES, PAPERS, type PaperSize } from '../state/paper.ts';

import { toneOf, type HighlightTone } from '../editor/Highlight.ts';
import { pointsOf } from '../editor/textFormat.ts';
import type { PMDoc, PMNode } from '../core/types.ts';
import type { Walk, WalkedDocument } from './walk.ts';

/**
 * What a document's body is a list of.
 *
 * It was `Paragraph[]` everywhere until tables arrived, and it had to stop
 * being that: a `Table` is a sibling of a paragraph in Word's model rather
 * than something that can live inside one, so the array that collects a page
 * has to be able to hold both. Everything that walks a document threads this
 * type, which is why the change is wide and shallow rather than deep.
 */
type DocxBlock = Paragraph | Table;

/**
 * `file` is a page being saved back over the Word document it was opened
 * from. Only the body goes in: no title heading and no page-number footer,
 * because neither was in the file, and a save that added them would add them
 * again on the next open and the next save, until the document was mostly
 * furniture.
 */
export type DocxPreset = 'reading' | 'manuscript' | 'file';

export interface ManuscriptDetails {
  /** Runs in the header as `Surname / TITLE / page`. */
  surname: string;
  title: string;
  author: string;
  contact: string;
}

const BULLETS = 'palmanote-bullets';
const NUMBERS = 'palmanote-numbers';
const LIST_STYLE = 'ListParagraph';

/** Word's own styles for code, so an editor can restyle it in one go. */
const CODE_STYLE = 'HTMLPreformatted';
const CODE_CHARACTER_STYLE = 'HTMLCode';
const CODE_FONT = 'Consolas';

/** Emoji need their own run with an explicit font, or Word substitutes a box. */
const EMOJI = /(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)/gu;
const EMOJI_FONT = 'Segoe UI Emoji';

/**
 * Word has sixteen named highlight colours and no others, so the four
 * highlights map onto four of them. An editor opening the file gets real Word
 * highlights they can clear from the ribbon, not a shaded run they have to
 * fight. Word's are the saturated originals rather than the tints drawn on
 * screen, which is as close as the format goes.
 */
type DocxHighlight = NonNullable<IRunOptions['highlight']>;

const HIGHLIGHT_COLOURS: Record<HighlightTone, DocxHighlight> = {
  yellow: 'yellow',
  green: 'green',
  blue: 'cyan',
  red: 'red',
};

/** Pictures, already read out of the library — see loadAssets in index.ts. */
export interface ExportAsset {
  bytes: Uint8Array;
  width: number;
  height: number;
  extension: string;
}

/**
 * Word measures pictures in points, and a picture may be as wide as the space
 * between the margins of the paper it is set on. Anything wider is scaled down
 * to fit; anything narrower is left at its own size rather than blown up to
 * fill the line. Set per run, from the paper and the preset's margins.
 */
let maxImagePoints = 6.5 * 72;

/** CSS pixels to points, the ratio every screenshot on a normal display uses. */
const POINTS_PER_PIXEL = 0.75;

let assetsForRun = new Map<string, ExportAsset>();

export async function docxFromWalk(
  walk: Walk,
  preset: DocxPreset,
  details: ManuscriptDetails,
  assets: Map<string, ExportAsset> = new Map(),
  sheet: PaperSize = PAPERS.a4,
): Promise<Uint8Array> {
  const manuscript = preset === 'manuscript';
  const asFile = preset === 'file';
  // Manuscript convention and a saved file both keep Word's inch all round —
  // the file is what page view shows, so it is set on the same margins.
  // Reading copies breathe a little wider at the sides.
  const side = manuscript || asFile ? MARGIN_INCHES : 1.25;
  maxImagePoints = (sheet.width - 2 * side) * 72;
  const children: DocxBlock[] = [];
  // The walk is depth-first and synchronous all the way down; threading a map
  // through nine functions to reach one `case` would cost more than it says.
  assetsForRun = assets;

  if (manuscript) children.push(...titlePage(details, walk.totalWords));

  walk.documents.forEach((entry, index) => {
    if (asFile) children.push(...bodyParagraphs(entry.content, false));
    else children.push(...documentParagraphs(entry, manuscript, index === 0 && !manuscript));
  });

  const document = new Document({
    creator: details.author || 'PalmaNote',
    title: details.title || walk.title,
    numbering: { config: numbering() },
    styles: manuscript ? manuscriptStyles() : readingStyles(),
    sections: [
      {
        properties: {
          page: {
            // Rounded rather than truncated, which is what
            // convertInchesToTwip does: Word's own A4 is 11906 × 16838.
            size: {
              width: Math.round(sheet.width * 1440),
              height: Math.round(sheet.height * 1440),
            },
            margin: {
              top: convertInchesToTwip(MARGIN_INCHES),
              right: convertInchesToTwip(side),
              bottom: convertInchesToTwip(MARGIN_INCHES),
              left: convertInchesToTwip(side),
            },
          },
          titlePage: manuscript,
        },
        headers: manuscript ? { default: runningHeader(details) } : undefined,
        footers: manuscript || asFile ? undefined : { default: pageFooter() },
        children,
      },
    ],
  });

  /*
    `toArrayBuffer`, not `toBuffer`.

    `toBuffer` asks the zip writer for a Node Buffer, which a browser does not
    have — the export died with "nodebuffer is not supported by this platform"
    the first time somebody exported a Word file from the web build. It went
    unnoticed because every test of this file runs in Node, where a Buffer is
    exactly what you get.

    An ArrayBuffer is the one output both platforms have, so this is a single
    path rather than a branch — and a branch is what would have let the two
    drift apart again.
  */
  return Packer.toArrayBuffer(document).then((buffer) => new Uint8Array(buffer));
}

// --------------------------------------------------------------- structure

function documentParagraphs(
  entry: WalkedDocument,
  manuscript: boolean,
  first: boolean,
): DocxBlock[] {
  const out: DocxBlock[] = [];
  const heading = entry.depth === 0 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2;
  const isChapter = entry.depth === 0;

  if (entry.meta.title) {
    out.push(
      new Paragraph({
        heading,
        // Manuscript convention: every chapter starts on a fresh page.
        pageBreakBefore: manuscript && isChapter,
        children: runs(entry.meta.title),
      }),
    );
  } else if (manuscript && isChapter && !first) {
    out.push(new Paragraph({ children: [new PageBreak()] }));
  }

  out.push(...bodyParagraphs(entry.content, manuscript));
  return out;
}

function bodyParagraphs(doc: PMDoc | null, manuscript: boolean): DocxBlock[] {
  if (!doc?.content) return [];
  const out: DocxBlock[] = [];
  for (const node of doc.content) block(node, out, manuscript, 0);
  return out;
}

type DocxAlignment = (typeof AlignmentType)[keyof typeof AlignmentType];

/**
 * A paragraph's alignment as Word spells it, or nothing for the default.
 *
 * Left is never written: a paragraph with no `w:jc` follows its style, and
 * writing an explicit left would pin it there against a template that centres.
 */
function alignmentOf(node: PMNode): DocxAlignment | undefined {
  switch (node.attrs?.textAlign) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    default:
      return undefined;
  }
}

function block(node: PMNode, out: DocxBlock[], manuscript: boolean, level: number): void {
  switch (node.type) {
    case 'heading': {
      const value = Number(node.attrs?.level ?? 1);
      out.push(
        new Paragraph({
          heading:
            value === 1
              ? HeadingLevel.HEADING_1
              : value === 2
                ? HeadingLevel.HEADING_2
                : HeadingLevel.HEADING_3,
          alignment: alignmentOf(node),
          children: inlineRuns(node),
        }),
      );
      return;
    }
    case 'blockquote':
      for (const child of node.content ?? []) {
        out.push(
          new Paragraph({
            style: 'Quote',
            indent: { left: convertInchesToTwip(0.5) },
            children: inlineRuns(child),
          }),
        );
      }
      return;
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      for (const item of node.content ?? []) listItem(node.type, item, out, manuscript, level);
      return;
    case 'nestedList': {
      const title = String(node.attrs?.title ?? 'Untitled list').trim() || 'Untitled list';
      out.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(title)] }));
      for (const child of node.content ?? []) block(child, out, manuscript, level);
      return;
    }
    case 'sceneBreak':
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          indent: { firstLine: 0 },
          children: [new TextRun('#')],
        }),
      );
      return;
    // One Word paragraph per line, in the named `HTMLPreformatted` style Word
    // itself uses for pasted code. Not one paragraph with breaks in it: a
    // reader wrapping the file needs each line to be a line, and the outline
    // pane counts paragraphs.
    case 'codeBlock': {
      const body = (node.content ?? []).map((child) => child.text ?? '').join('');
      for (const line of body.split('\n')) {
        out.push(
          new Paragraph({
            style: CODE_STYLE,
            indent: { firstLine: 0, left: convertInchesToTwip(0.25) },
            children: [new TextRun({ text: line, font: CODE_FONT })],
          }),
        );
      }
      return;
    }
    case 'image': {
      // Embedded, not linked. A .docx is a zip, and the picture travels inside
      // it — which is the whole reason this format exists as an export: it is
      // the one you can attach to an email without losing half of it.
      const asset = assetsForRun.get(String(node.attrs?.id ?? ''));
      if (!asset) return;
      const scale = Math.min(1, maxImagePoints / (asset.width * POINTS_PER_PIXEL));
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          indent: { firstLine: 0 },
          children: [
            new ImageRun({
              type: asset.extension === 'jpg' ? 'jpg' : (asset.extension as 'png' | 'gif'),
              data: asset.bytes,
              transformation: {
                width: Math.round(asset.width * POINTS_PER_PIXEL * scale),
                height: Math.round(asset.height * POINTS_PER_PIXEL * scale),
              },
              altText: node.attrs?.alt
                ? { name: String(node.attrs.alt), title: String(node.attrs.alt), description: String(node.attrs.alt) }
                : undefined,
            }),
          ],
        }),
      );
      return;
    }
    case 'table':
      out.push(docxTable(node));
      return;
    case 'paragraph':
      out.push(
        new Paragraph({
          // A centred line is not indented: the indent would push it half an
          // inch off the centre it was put on.
          indent: manuscript && !alignmentOf(node) ? { firstLine: convertInchesToTwip(0.5) } : undefined,
          alignment: alignmentOf(node),
          children: inlineRuns(node),
        }),
      );
      return;
    default:
      for (const child of node.content ?? []) block(child, out, manuscript, level);
  }
}

/**
 * A real Word table, not a picture of one and not tab stops.
 *
 * Everything about it is deliberately plain, for the same reason the rest of
 * this file uses named styles: what arrives should be a table the recipient
 * can restyle, add a row to and sort, rather than a shape that happens to look
 * right. Hairline borders in grey, a shaded header row marked `tableHeader` so
 * Word repeats it across a page break, and no widths — Word's own auto layout
 * sizes columns to their contents exactly as the screen does.
 *
 * The cells are rendered as though the preset were the reading one, and that
 * is the point of passing `false` below rather than threading the preset in:
 * the manuscript preset indents the first line of every paragraph by half an
 * inch, which is right for prose and absurd in a table cell, where it pushes
 * the first word of every entry away from its own left border.
 */
function docxTable(node: PMNode): Table {
  const edge = { style: BorderStyle.SINGLE, size: 2, color: '999999' };
  const rows = node.content ?? [];

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: edge,
      bottom: edge,
      left: edge,
      right: edge,
      insideHorizontal: edge,
      insideVertical: edge,
    },
    rows: rows.map((row) => {
      const header = (row.content ?? []).every((cell) => cell.type === 'tableHeader');
      return new TableRow({
        tableHeader: header,
        children: (row.content ?? []).map((cell) => {
          const body: DocxBlock[] = [];
          for (const child of cell.content ?? []) block(child, body, false, 0);
          return new TableCell({
            shading: header
              ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F2F2F2' }
              : undefined,
            columnSpan: Number(cell.attrs?.colspan ?? 1),
            rowSpan: Number(cell.attrs?.rowspan ?? 1),
            // A cell is never empty in Word's model; one empty paragraph is
            // what an empty cell is made of.
            children: body.length > 0 ? body : [new Paragraph({ children: [] })],
          });
        }),
      });
    }),
  });
}

function listItem(
  listType: string,
  item: PMNode,
  out: DocxBlock[],
  manuscript: boolean,
  level: number,
): void {
  const checked = listType === 'taskList' ? Boolean(item.attrs?.checked) : null;
  let first = true;
  for (const child of item.content ?? []) {
    if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
      for (const nested of child.content ?? []) {
        listItem(child.type, nested, out, manuscript, Math.min(level + 1, 2));
      }
      continue;
    }
    const marker = first && checked !== null ? [new TextRun(checked ? '☒ ' : '☐ ')] : [];
    out.push(
      new Paragraph({
        style: LIST_STYLE,
        numbering:
          listType === 'orderedList'
            ? { reference: NUMBERS, level }
            : listType === 'bulletList'
              ? { reference: BULLETS, level }
              : undefined,
        indent: listType === 'taskList' ? { left: convertInchesToTwip(0.25 + level * 0.25) } : undefined,
        alignment: alignmentOf(child),
        children: [...marker, ...inlineRuns(child)],
      }),
    );
    first = false;
  }
}

// ------------------------------------------------------------------- runs

function inlineRuns(node: PMNode): InlineChild[] {
  const out: InlineChild[] = [];
  for (const child of node.content ?? []) {
    if (child.type === 'hardBreak') {
      out.push(new TextRun({ text: '', break: 1 }));
      continue;
    }
    if (child.type === 'pageLink') {
      out.push(...runs(String(child.attrs?.label ?? 'Untitled'), { italics: true }));
      continue;
    }
    // The same shortcode markdown writes. Word could hold the picture — `docx`
    // has ImageRun — but reading the bytes is async and this walk is not, so
    // that is a change to make deliberately rather than in passing.
    if (child.type === 'sticker') {
      out.push(...runs(`:${String(child.attrs?.id ?? '')}:`));
      continue;
    }
    if (child.type !== 'text') {
      out.push(...inlineRuns(child));
      continue;
    }
    const marks = child.marks?.map((mark) => mark.type) ?? [];
    // Only the marks that are on. Writing `bold: false` emits an explicit
    // <w:b w:val="false"/>, which overrides the paragraph style — a heading
    // carrying that would come out of Word un-bolded.
    const format: RunFormat = {};
    if (marks.includes('bold')) format.bold = true;
    if (marks.includes('italic')) format.italics = true;
    // The one that silently disappears if you forget it.
    if (marks.includes('strike')) format.strike = true;
    if (marks.includes('underline')) format.underline = {};
    // Colour as the hex it is drawn in, without the hash Word does not take;
    // size in the half-points Word counts in.
    const style = child.marks?.find((mark) => mark.type === 'textStyle')?.attrs;
    const colour = typeof style?.color === 'string' ? /^#?([0-9a-f]{6})$/i.exec(style.color.trim())?.[1] : undefined;
    if (colour) format.color = colour.toUpperCase();
    const points = pointsOf(style?.fontSize);
    if (points) format.size = Math.round(points * 2);
    // Word's own character style for code, plus the font, because the style
    // alone is not present in every template this file might be opened with.
    if (marks.includes('code')) {
      format.style = CODE_CHARACTER_STYLE;
      format.font = CODE_FONT;
    }
    // `toneOf` rather than the raw attribute, so a page written before the
    // highlights were renamed still exports as the colour it shows on screen.
    const highlight = child.marks?.find((mark) => mark.type === 'highlight');
    if (highlight) format.highlight = HIGHLIGHT_COLOURS[toneOf(highlight.attrs?.tone)];

    // A real Word hyperlink, not blue text: `docx` writes the relationship
    // into the package for us, so the link is clickable in Word and survives
    // the trip through Google Docs.
    const href = child.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
    if (typeof href === 'string' && href.length > 0) {
      out.push(
        new ExternalHyperlink({
          link: href,
          children: runs(child.text ?? '', { ...format, style: 'Hyperlink' }),
        }),
      );
      continue;
    }
    out.push(...runs(child.text ?? '', format));
  }
  return out.length > 0 ? out : [new TextRun('')];
}

type InlineChild = TextRun | ExternalHyperlink;

interface RunFormat {
  bold?: true;
  italics?: true;
  strike?: true;
  underline?: Record<string, never>;
  color?: string;
  size?: number;
  highlight?: DocxHighlight;
  style?: string;
  font?: string;
}

/** Splits emoji into their own runs so Word has a font that can draw them. */
function runs(text: string, format: RunFormat = {}) {
  return text
    .split(EMOJI)
    .filter((part) => part.length > 0)
    .map((part) =>
      EMOJI.test(part) || /\p{Extended_Pictographic}/u.test(part)
        ? new TextRun({ ...format, text: part, font: EMOJI_FONT })
        : new TextRun({ ...format, text: part }),
    );
}

// ----------------------------------------------------------------- chrome

function titlePage(details: ManuscriptDetails, words: number): Paragraph[] {
  const line = (text: string, alignment: (typeof AlignmentType)[keyof typeof AlignmentType]) =>
    new Paragraph({ alignment, children: [new TextRun(text)] });
  const rounded = Math.round(words / 100) * 100;

  return [
    ...(details.author ? [line(details.author, AlignmentType.LEFT)] : []),
    ...details.contact.split('\n').filter(Boolean).map((entry) => line(entry, AlignmentType.LEFT)),
    ...Array.from({ length: 8 }, () => new Paragraph({ children: [] })),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: (details.title || 'Untitled').toUpperCase() })],
    }),
    ...(details.author
      ? [line(`by ${details.author}`, AlignmentType.CENTER), new Paragraph({ children: [] })]
      : []),
    line(`about ${rounded.toLocaleString('en-US')} words`, AlignmentType.CENTER),
    new Paragraph({ children: [new PageBreak()] }),
  ];
}

function runningHeader(details: ManuscriptDetails): Header {
  const surname = details.surname || details.author.split(/\s+/).at(-1) || 'Author';
  return new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        children: [
          new TextRun(`${surname} / ${(details.title || 'Untitled').toUpperCase()} / `),
          new TextRun({ children: [PageNumber.CURRENT] }),
        ],
      }),
    ],
  });
}

function pageFooter(): Footer {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ children: [PageNumber.CURRENT] })],
      }),
    ],
  });
}

// ----------------------------------------------------------------- styles

function numbering() {
  return [
    {
      reference: BULLETS,
      levels: [0, 1, 2].map((level) => ({
        level,
        format: LevelFormat.BULLET,
        text: ['•', '◦', '▪'][level]!,
        alignment: AlignmentType.LEFT,
        style: {
          paragraph: {
            indent: {
              left: convertInchesToTwip(0.25 + level * 0.25),
              hanging: convertInchesToTwip(0.25),
            },
          },
        },
      })),
    },
    {
      reference: NUMBERS,
      levels: [0, 1, 2].map((level) => ({
        level,
        format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level]!,
        text: `%${level + 1}.`,
        alignment: AlignmentType.LEFT,
        style: {
          paragraph: {
            indent: {
              left: convertInchesToTwip(0.25 + level * 0.25),
              hanging: convertInchesToTwip(0.25),
            },
          },
        },
      })),
    },
  ];
}

/** Industry standard for submission: Times, 12pt, double-spaced, indented. */
function manuscriptStyles() {
  const font = 'Times New Roman';
  const size = 24; // half-points
  return {
    default: {
      document: { run: { font, size } },
      heading1: {
        run: { font, size, bold: false },
        paragraph: {
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 480, line: 480 },
        },
      },
      heading2: {
        run: { font, size, bold: false },
        paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 240, after: 240, line: 480 } },
      },
      heading3: {
        run: { font, size, italics: true },
        paragraph: { spacing: { before: 240, after: 0, line: 480 } },
      },
    },
    paragraphStyles: [
      {
        id: 'Normal',
        name: 'Normal',
        run: { font, size },
        paragraph: { spacing: { before: 0, after: 0, line: 480 } },
      },
      {
        id: LIST_STYLE,
        name: 'List Paragraph',
        basedOn: 'Normal',
        quickFormat: true,
        run: { font, size },
        paragraph: { spacing: { before: 0, after: 0, line: 480 }, indent: { firstLine: 0 } },
      },
      {
        id: 'Quote',
        name: 'Quote',
        basedOn: 'Normal',
        run: { font, size },
        paragraph: { spacing: { before: 0, after: 0, line: 480 }, indent: { firstLine: 0 } },
      },
      // Single-spaced even here: double-spacing code makes it unreadable, and
      // the reason a manuscript is double-spaced — room to write between the
      // lines — does not apply to a block nobody is going to line-edit.
      {
        id: CODE_STYLE,
        name: 'HTML Preformatted',
        basedOn: 'Normal',
        run: { font: CODE_FONT, size: 20 },
        paragraph: { spacing: { before: 0, after: 0, line: 240 }, indent: { firstLine: 0 } },
      },
    ],
    characterStyles: CODE_AND_LINK_STYLES,
  };
}

/** Comfortable, single-spaced, for handing to a friend. */
function readingStyles() {
  const font = 'Georgia';
  const size = 23;
  return {
    default: {
      document: { run: { font, size }, paragraph: { spacing: { after: 200, line: 300 } } },
      heading1: {
        run: { font: 'Calibri', size: 36, bold: true, color: '1A1A1A' },
        paragraph: { spacing: { before: 480, after: 200 } },
      },
      heading2: {
        run: { font: 'Calibri', size: 28, bold: true, color: '1A1A1A' },
        paragraph: { spacing: { before: 360, after: 160 } },
      },
      heading3: {
        run: { font: 'Calibri', size: 24, bold: true, color: '333333' },
        paragraph: { spacing: { before: 280, after: 120 } },
      },
    },
    paragraphStyles: [
      {
        id: 'Normal',
        name: 'Normal',
        run: { font, size },
        paragraph: { spacing: { after: 200, line: 300 } },
      },
      {
        id: LIST_STYLE,
        name: 'List Paragraph',
        basedOn: 'Normal',
        quickFormat: true,
        paragraph: { spacing: { after: 80, line: 300 } },
      },
      {
        id: 'Quote',
        name: 'Quote',
        basedOn: 'Normal',
        run: { italics: true, color: '444444' },
        paragraph: { spacing: { before: 160, after: 160, line: 300 } },
      },
      {
        id: CODE_STYLE,
        name: 'HTML Preformatted',
        basedOn: 'Normal',
        run: { font: CODE_FONT, size: 20 },
        paragraph: { spacing: { before: 0, after: 0, line: 240 } },
      },
    ],
    characterStyles: CODE_AND_LINK_STYLES,
  };
}

/**
 * The two character styles both presets share.
 *
 * `Hyperlink` is Word's own — declaring it means a link comes out looking like
 * a link in a document built from a blank template, rather than inheriting
 * whatever the reader's Normal happens to be.
 */
const CODE_AND_LINK_STYLES = [
  {
    id: CODE_CHARACTER_STYLE,
    name: 'HTML Code',
    basedOn: 'DefaultParagraphFont',
    quickFormat: true,
    run: { font: CODE_FONT, size: 20 },
  },
  {
    id: 'Hyperlink',
    name: 'Hyperlink',
    basedOn: 'DefaultParagraphFont',
    run: { color: '0563C1', underline: { type: UnderlineType.SINGLE } },
  },
];
