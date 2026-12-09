// Where on a page each match of the PDF redaction tool lies (#738): boxes
// in page space (points, origin top-left, y down), from the PDF's own
// character quads or from OCR word boxes. Pure functions.

import { findMatches, isUpright, LEVEL, unitsBox } from "./redact-match.mjs";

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

/**
 * The box of each unit of a page read from the PDF, as `findMatches` takes
 * it: unit `i`'s quad's box in `page.quads`, or null for a unit with no
 * glyph or one not upright on the page as it shows (`isUpright`), which
 * joins no comb's cells.
 */
export const uprightBoxes = (page) => (i) => {
  const q = page.quads.subarray(i * 8, i * 8 + 8);
  const along = [q[2] - q[0], q[3] - q[1]];
  const up = [q[0] - q[4], q[1] - q[5]];
  return isUpright(along, up) ? quadBox(page.quads, i) : null;
};

/**
 * The boxes covering each match on a page read from the PDF: `page.text`
 * with `page.quads`, eight numbers per text unit, all zero for a unit with
 * no glyph (a line break). One box per line a match covers: a line break
 * inside a match starts a new box.
 */
export function textBoxes(page, matches) {
  const glyph = (i) => quadBox(page.quads, i);
  const boxes = [];
  for (const { start, end } of matches) {
    let from = start;
    for (let i = start; i <= end; i += 1) {
      if (i === end || page.text[i] === "\n") {
        const box = unitsBox(glyph, from, i);
        if (box) {
          boxes.push(box);
        }
        from = i + 1;
      }
    }
  }
  return boxes;
}

/**
 * Whether a glyph of `match` on `page` (as `readPage` gives it) runs off
 * the level, as turned or tilted text does. Such a match's box is removed
 * whole: a band (`textBand`) across it would miss the ends.
 */
export function isSideways(page, { start, end }) {
  for (let i = start; i < end; i += 1) {
    const q = page.quads.subarray(i * 8, i * 8 + 8);
    if (Math.abs(q[3] - q[1]) > LEVEL * Math.abs(q[2] - q[0])) {
      return true;
    }
  }
  return false;
}

/** The share of a found box's height its text band leaves off, top and bottom. */
const BAND_INSET = 0.3;

/**
 * The middle of a level match's box, top to bottom, where text under it is
 * removed: a glyph's box runs from its font's ascender to its descender,
 * so a line's boxes reach into the lines above and below, and a word there
 * would go with the name.
 */
export function textBand([x0, y0, x1, y1]) {
  const inset = (y1 - y0) * BAND_INSET;
  return [x0, y0 + inset, x1, y1 - inset];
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
 * `{ text, bbox: { x0, y0, x1, y1 } }` in raster pixels. The lines are
 * matched as one text, a line break between two and a space between two
 * words, with each word's box around its ink, so a phone number split
 * over words still matches and a comb field's cells join across the lines
 * OCR puts them on.
 * Gives the lines again as `{ text, box, redact }` words, `box` in page
 * space through `toPage`, `redact` true for every word a match touches;
 * and the matches.
 */
export function ocrLines(lines, terms, dictionary, toPage) {
  let text = "";
  const boxes = [];
  const append = (piece, box) => {
    text += piece;
    boxes.push(...new Array(piece.length).fill(box));
  };
  const spans = lines.map((words, line) => {
    if (line > 0) {
      append("\n", null);
    }
    return words.map((word, i) => {
      if (i > 0) {
        append(" ", null);
      }
      const start = text.length;
      const { x0, y0, x1, y1 } = word.bbox;
      append(word.text, [x0, y0, x1, y1]);
      return [start, text.length];
    });
  });
  const matches = findMatches(text, terms, dictionary, {
    boxOf: (i) => boxes[i] ?? null,
    ink: true,
  });
  const marked = lines.map((words, line) =>
    words.map((word, i) => {
      const [from, to] = spans[line][i];
      const { x0, y0, x1, y1 } = word.bbox;
      return {
        box: toPage([x0, y0, x1, y1]),
        redact: matches.some((m) => from < m.end && to > m.start),
        text: word.text,
      };
    })
  );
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
