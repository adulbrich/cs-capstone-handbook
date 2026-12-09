import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSideways,
  ocrBoxes,
  ocrLines,
  pixelsToPage,
  textBand,
  textBoxes,
} from "./redact-boxes.mjs";

const terms = {
  capitalized: new Set(),
  exact: new Set(["ottoline", "quillfeather"]),
  ids: new Set(),
  typo: ["ottoline", "quillfeather"],
};
const dictionary = new Set();

/** Quads for `text` laid out on one line per "\n", 10 points per character. */
function layout(text) {
  const quads = new Float32Array(text.length * 8);
  let x = 0;
  let line = 0;
  for (const [i, ch] of [...text].entries()) {
    if (ch === "\n") {
      line += 1;
      x = 0;
      continue;
    }
    const y0 = line * 20;
    quads.set([x, y0, x + 10, y0, x, y0 + 12, x + 10, y0 + 12], i * 8);
    x += 10;
  }
  return quads;
}

test("textBoxes gives one box per line a match covers", () => {
  const text = "By Ottoline Quill-\nfeather";
  const boxes = textBoxes({ quads: layout(text), text }, [
    { end: 11, start: 3 },
    { end: text.length, start: 12 },
  ]);
  assert.deepEqual(boxes, [
    [30, 0, 110, 12],
    [120, 0, 180, 12],
    [0, 20, 70, 32],
  ]);
});

test("textBoxes skips characters with no quad", () => {
  const text = "Ottoline";
  const quads = layout(text);
  quads.fill(0, 0, 8);
  assert.deepEqual(textBoxes({ quads, text }, [{ end: 8, start: 0 }]), [
    [10, 0, 80, 12],
  ]);
});

test("textBand keeps a box's middle, top to bottom, and its whole width", () => {
  assert.deepEqual(textBand([0, 0, 50, 20]), [0, 6, 50, 14]);
});

test("isSideways tells a match with a turned or tilted glyph from a level one", () => {
  const text = "Ottoline";
  const match = { end: 8, start: 0 };
  const withGlyph = (quad) => {
    const quads = layout(text);
    quads.set(quad, 2 * 8);
    return { quads, text };
  };
  assert.equal(isSideways({ quads: layout(text), text }, match), false);
  // The third glyph turned a quarter, then tilted 1 point in 10, then 0.3.
  assert.equal(
    isSideways(withGlyph([20, 0, 20, 10, 8, 0, 8, 10]), match),
    true
  );
  assert.equal(
    isSideways(withGlyph([20, 1, 30, 0, 20, 13, 30, 12]), match),
    true
  );
  assert.equal(
    isSideways(withGlyph([20, 0.3, 30, 0, 20, 12.3, 30, 12]), match),
    false
  );
});

const word = (text, x0, y0, x1, y1) => ({ bbox: { x0, x1, y0, y1 }, text });

test("ocrBoxes boxes every word a match touches, mapped to the page", () => {
  const lines = [
    [
      word("Screenshot:", 0, 0, 100, 20),
      word("Ottoline", 110, 0, 190, 20),
      word("Quillfeather's", 200, 0, 330, 20),
    ],
    [
      word("call", 0, 40, 40, 60),
      word("(541)", 50, 40, 100, 60),
      word("555-0199", 110, 40, 190, 60),
    ],
  ];
  // Pixels at 2 per point, with the raster starting at the page origin.
  const toPage = ([x0, y0, x1, y1]) => [x0 / 2, y0 / 2, x1 / 2, y1 / 2];
  const { boxes, matches } = ocrBoxes(lines, terms, dictionary, toPage, 1);
  assert.deepEqual(boxes, [
    [54, -1, 96, 11],
    [99, -1, 166, 11],
    [24, 19, 51, 31],
    [54, 19, 96, 31],
  ]);
  assert.deepEqual(
    matches.map((m) => m.kind),
    ["name", "name", "phone"]
  );
});

test("ocrLines marks each word a match touches and keeps the others", () => {
  const lines = [
    [word("Ottoline", 0, 0, 80, 20), word("wrote", 90, 0, 140, 20)],
  ];
  const toPage = pixelsToPage({ scale: 2, x: 10, y: 0 });
  const { lines: marked } = ocrLines(lines, terms, dictionary, toPage);
  assert.deepEqual(marked, [
    [
      { box: [5, 0, 45, 10], redact: true, text: "Ottoline" },
      { box: [50, 0, 75, 10], redact: false, text: "wrote" },
    ],
  ]);
});

test("ocrLines joins a comb field's cells across the lines OCR reads them in", () => {
  // OCR's sparse reading puts the first cell on a line of its own. Cells
  // 40 pixels apart, each one's ink 12 across and 17 high.
  const at = (char, i) => word(char, i * 40, 0, i * 40 + 12, 17);
  const lines = [
    [at("O", 0)],
    [..."ttoline"].map((char, i) => at(char, i + 1)),
  ];
  const toPage = pixelsToPage({ scale: 2, x: 0, y: 0 });
  const { lines: marked, matches } = ocrLines(lines, terms, dictionary, toPage);
  assert.deepEqual(
    marked.flat().map((w) => w.redact),
    new Array(8).fill(true)
  );
  assert.deepEqual(
    matches.map((m) => [m.kind, m.word]),
    [["name", "ottoline"]]
  );
});
