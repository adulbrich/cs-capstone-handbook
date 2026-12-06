// Where on a page each match of the PDF redaction tool lies (#738): boxes
// in page space (points, origin top-left, y down), from the PDF's own
// character quads or from OCR word boxes. Pure functions.

import { findMatches } from "./redact-match.mjs";

/** A quad's axis-aligned box, or null for a character with no quad. */
function quadBox(quads, i) {
  const q = quads.subarray(i * 8, i * 8 + 8);
  if (q.every((v) => v === 0)) {
    return null;
  }
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const union = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

/**
 * The boxes covering each match on a page read from the PDF: `page.text`
 * with `page.quads`, eight numbers per text unit, all zero for a unit with
 * no glyph (a line break). One box per line a match covers: a line break
 * inside a match starts a new box.
 */
export function textBoxes(page, matches) {
  const boxes = [];
  for (const { start, end } of matches) {
    let box = null;
    for (let i = start; i < end; i += 1) {
      if (page.text[i] === "\n") {
        if (box) {
          boxes.push(box);
        }
        box = null;
        continue;
      }
      const glyph = quadBox(page.quads, i);
      if (glyph) {
        box = box ? union(box, glyph) : glyph;
      }
    }
    if (box) {
      boxes.push(box);
    }
  }
  return boxes;
}

const SPACE = /\s/u;

/** The share of a found box's height its text band leaves off, top and bottom. */
const BAND_INSET = 0.3;

/**
 * The middle of a found box, top to bottom, where text under it is
 * removed: a glyph's box runs from its font's ascender to its descender,
 * so a line's boxes reach into the lines above and below, and a word there
 * would go with the name. A glyph the band misses is left over
 * (`glyphsLeft`), and removed whole in the next round.
 */
export function textBand([x0, y0, x1, y1]) {
  const inset = (y1 - y0) * BAND_INSET;
  return [x0, y0 + inset, x1, y1 - inset];
}

/** Whether the centre of `inner` lies inside `outer`. */
export function centredIn(outer, inner) {
  const x = (inner[0] + inner[2]) / 2;
  const y = (inner[1] + inner[3]) / 2;
  return x > outer[0] && x < outer[2] && y > outer[1] && y < outer[3];
}

/**
 * The boxes of `boxes` a glyph of `page` (as `readPage` gives it) is still
 * centred in: text a band left, as on a sideways line.
 */
export function glyphsLeft(page, boxes) {
  const left = new Set();
  for (let i = 0; i < page.text.length; i += 1) {
    const glyph = SPACE.test(page.text[i]) ? null : quadBox(page.quads, i);
    for (const box of glyph ? boxes : []) {
      if (centredIn(box, glyph)) {
        left.add(box);
      }
    }
  }
  return [...left];
}

/**
 * The function mapping a box in a rendered page's pixels to page space,
 * from `renderPage`'s `x`, `y`, and `scale`.
 */
export const pixelsToPage =
  ({ x, y, scale }) =>
  ([x0, y0, x1, y1]) => [
    (x0 + x) / scale,
    (y0 + y) / scale,
    (x1 + x) / scale,
    (y1 + y) / scale,
  ];

/**
 * OCR's lines with each word marked: `lines` holds each line's words as
 * `{ text, bbox: { x0, y0, x1, y1 } }` in raster pixels. Each line is matched
 * as one string, so a phone number split over words still matches. Gives
 * the lines again as `{ text, box, redact }` words, `box` in page space
 * through `toPage`, `redact` true for every word a match touches; and the
 * matches.
 */
export function ocrLines(lines, terms, dictionary, toPage) {
  const marked = [];
  const matches = [];
  for (const words of lines) {
    let text = "";
    const spans = words.map((w) => {
      const start = text.length + (text ? 1 : 0);
      text = text ? `${text} ${w.text}` : w.text;
      return [start, text.length];
    });
    const found = findMatches(text, terms, dictionary);
    matches.push(...found);
    marked.push(
      words.map((word, i) => {
        const [from, to] = spans[i];
        const { x0, y0, x1, y1 } = word.bbox;
        return {
          box: toPage([x0, y0, x1, y1]),
          redact: found.some((m) => from < m.end && to > m.start),
          text: word.text,
        };
      })
    );
  }
  return { lines: marked, matches };
}

/**
 * The boxes and matches OCR found, for a page that keeps its layout: each
 * word a match touches, boxed whole in page space and grown by `pad`
 * points on each side. Gives `ocrLines`'s marked `lines` too.
 */
export function ocrBoxes(lines, terms, dictionary, toPage, pad) {
  const marked = ocrLines(lines, terms, dictionary, toPage);
  const boxes = marked.lines
    .flat()
    .filter((word) => word.redact)
    .map(({ box: [a, b, c, d] }) => [a - pad, b - pad, c + pad, d + pad]);
  return { boxes, lines: marked.lines, matches: marked.matches };
}
