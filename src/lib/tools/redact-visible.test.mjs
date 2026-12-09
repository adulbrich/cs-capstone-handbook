import assert from "node:assert/strict";
import { test } from "node:test";
import * as mupdf from "mupdf";
import {
  buildFixture,
  buildHidden,
  buildScanned,
  KEPT,
} from "./redact-pdf.fixture.mjs";
import { normalizePdf, openPdf, readPage } from "./redact-pdf.mjs";
import { drawnAsOther, hiddenText } from "./redact-visible.mjs";

/** `hiddenText` on every page of `bytes`, as the tool opens a file. */
function everyPage(bytes) {
  const source = openPdf(mupdf, bytes);
  const normalized = normalizePdf(mupdf, bytes);
  const doc = openPdf(mupdf, normalized);
  return Array.from({ length: doc.countPages() }, (_, index) =>
    hiddenText(mupdf, { bytes: normalized, doc, source }, index)
  );
}

/** The box of the line of `read`, a `readPage` result, that reads `words`. */
function lineBox({ quads, text }, words) {
  let at = 0;
  for (const line of text.split("\n")) {
    if (line === words) {
      const corners = [...quads.subarray(at * 8, (at + line.length) * 8)];
      const xs = corners.filter((_, i) => i % 2 === 0);
      const ys = corners.filter((_, i) => i % 2 === 1);
      return [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      ];
    }
    at += line.length + 1;
  }
  throw new Error(`no line reads "${words}"`);
}

/** Whether boxes `a` and `b` share some area. */
const overlap = (a, b) =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The text page `index` of `bytes` reads once `probes` are redacted. */
function afterProbes(bytes, index, probes) {
  const doc = openPdf(mupdf, bytes);
  const page = doc.loadPage(index);
  page
    .createAnnotation("Redact")
    .setQuadPoints(
      probes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y0, x0, y1, x1, y1])
    );
  page.applyRedactions(
    false,
    mupdf.PDFPage.REDACT_IMAGE_NONE,
    mupdf.PDFPage.REDACT_LINE_ART_NONE,
    mupdf.PDFPage.REDACT_TEXT_REMOVE
  );
  return readPage(mupdf, doc, index).text;
}

const FILE_REASONS = new Set([
  "invisible",
  "layer",
  "outside",
  "tiny",
  "transparent",
]);

/** A page's hidden lines found by the file, as `{ text, reason }`. */
const byFile = ({ hidden }) =>
  hidden
    .filter(({ reason }) => FILE_REASONS.has(reason))
    .map(({ text, reason }) => ({ reason, text }));

test("drawnAsOther tells a glyph drawn as another letter from a form of its own", () => {
  const font = (map) => ({
    encodeCharacter: (c) => map.get(c) ?? 0,
    getName: () => String(map.size),
  });
  const latin = font(
    new Map([
      [0x4f, 1],
      [0x58, 2],
      [0x66, 3],
      [0xfb_01, 4],
    ])
  );
  assert.equal(drawnAsOther(latin, 2, 0x4f), true, "an X reporting O");
  assert.equal(
    drawnAsOther(latin, 9, 0x61),
    false,
    "a small cap the map gives no character"
  );
  assert.equal(drawnAsOther(latin, 1, 0x4f), false, "O drawn as O");
  const smallCaps = font(
    new Map([
      [0x61, 6],
      [0xf7_61, 7],
    ])
  );
  assert.equal(
    drawnAsOther(smallCaps, 7, 0x61),
    false,
    "a small cap the font puts in the Private Use Area"
  );
  const arabic = font(
    new Map([
      [0x6_27, 10],
      [0xfe_8e, 11],
    ])
  );
  assert.equal(drawnAsOther(arabic, 11, 0x6_27), false, "alef's final form");
  assert.equal(
    drawnAsOther(font(new Map()), 5, 0x4f),
    false,
    "a font with no map"
  );
});

test("hiddenText finds by the file what is drawn invisible, transparent, tiny, in a layer off, or outside the crop", () => {
  const fixture = everyPage(buildFixture(mupdf));
  const hidden = everyPage(buildHidden(mupdf));
  assert.deepEqual(
    fixture.map(byFile),
    [
      [
        { reason: "layer", text: "Signed Ottoline" },
        { reason: "invisible", text: "Invisible Quillfeather" },
      ],
      [],
      [{ reason: "outside", text: "Corner Quillfeather" }],
      [{ reason: "layer", text: "Layer Quillfeather" }],
    ],
    "the comment drawn into page 1 and its form field's text show"
  );
  const drawn = readPage(
    mupdf,
    openPdf(mupdf, normalizePdf(mupdf, buildFixture(mupdf))),
    0
  );
  for (const words of ["Reviewed with Ottoline", "Quillfeather"]) {
    const shows = lineBox(drawn, words);
    for (const { box, text } of fixture[0].hidden) {
      assert.ok(!overlap(box, shows), `"${text}" on "${words}"`);
    }
  }
  assert.deepEqual(byFile(hidden[0]), [
    { reason: "transparent", text: "Transparent Ottoline" },
    { reason: "tiny", text: "Tiny Ottoline" },
  ]);
  for (const page of [...fixture, ...hidden]) {
    for (const { text } of page.hidden) {
      for (const word of text.split(" ")) {
        assert.ok(!KEPT.includes(word), `"${word}" in "${text}" shows`);
      }
      assert.ok(!text.includes("Visible line"), `"${text}" shows`);
      assert.ok(!text.includes("Lantern Rover"), `"${text}" shows`);
    }
  }
});

test("hiddenText counts a font's lie and the hidden text it cannot take alone", () => {
  const [cases, stacked, lying] = everyPage(buildHidden(mupdf));
  assert.equal(lying.lies, 4);
  assert.deepEqual(lying.hidden, []);
  assert.ok(stacked.stuck >= 1, "mode 3 text on visible letters");
  const texts = stacked.hidden
    .filter(({ reason }) => reason === "invisible")
    .map(({ text }) => text);
  // The "n" of "Hidden" shares most of its box with the "n" of "Shown",
  // so it is text a reader sees there.
  assert.deepEqual(texts, ["Hidde", "Behind"]);
  assert.equal(cases.stuck, 0);
  assert.equal(cases.lies, 0);
  const letters = cases.hidden.reduce(
    (sum, { text }) => sum + text.replaceAll(" ", "").length,
    0
  );
  assert.equal(cases.probes.length, letters, "a probe for each hidden letter");
  for (const [x0, y0, x1, y1] of cases.probes) {
    assert.ok(
      cases.hidden.some(
        ({ box }) =>
          box[0] <= x0 && box[1] <= y0 && x1 <= box[2] && y1 <= box[3]
      ),
      "each probe inside its line"
    );
  }
  const [, blank] = everyPage(buildScanned(mupdf));
  assert.deepEqual(blank, { hidden: [], lies: 0, probes: [], stuck: 0 });
});

/** The bytes of `doc` given one page of `content` over `resources`. */
function onePage(doc, resources, content) {
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, content));
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * A page drawing Helvetica's "X" reporting "fi", as a ligature glyph does
 * through its ToUnicode, then "Y": once shown, once in render mode 3.
 */
function ligaturePage() {
  const doc = new mupdf.PDFDocument();
  const fi = doc.addStream(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Fi def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <58> <00660069> <59> <0059> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
    {}
  );
  const font = doc.addObject({
    BaseFont: "Helvetica",
    Encoding: "WinAnsiEncoding",
    Subtype: "Type1",
    ToUnicode: fi,
    Type: "Font",
  });
  return onePage(
    doc,
    { Font: { F1: font } },
    "BT /F1 12 Tf 72 700 Td (XY) Tj ET\nBT /F1 12 Tf 3 Tr 72 600 Td (XY) Tj ET\n"
  );
}

test("hiddenText gives a ligature's letters its verdict and counts no lie for it", () => {
  const [page] = everyPage(ligaturePage());
  assert.equal(page.lies, 0, "a ligature draws its own letters");
  assert.deepEqual(byFile(page), [{ reason: "invisible", text: "fiY" }]);
  assert.equal(page.probes.length, 2, "one probe takes the ligature");
});

test("hiddenText takes text filled and stroked at once as one glyph each", () => {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const [page] = everyPage(
    onePage(
      doc,
      { ExtGState: { GS0: { CA: 0, ca: 0 } }, Font: { F1: helv } },
      "q /GS0 gs BT /F1 12 Tf 2 Tr 72 700 Td (Ghost) Tj ET Q\n"
    )
  );
  assert.deepEqual(byFile(page), [{ reason: "transparent", text: "Ghost" }]);
  assert.equal(page.probes.length, 5, "one probe takes the fill and stroke");
  assert.equal(page.stuck, 0);
});

/**
 * A page in a Type3 font whose codes "A" and "`" each draw a box, reported
 * through its ToUnicode as "A" and a left quote, as an old bitmap font
 * reports its quote.
 */
function type3Page() {
  const doc = new mupdf.PDFDocument();
  const box = doc.addStream("1000 0 0 0 600 700 d1 0 0 600 700 re f", {});
  const quote = doc.addStream(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T3 def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <0041> <60> <2018> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
    {}
  );
  const font = doc.addObject({
    CharProcs: { a: box, q: box },
    Encoding: { Differences: [65, "a", 96, "q"], Type: "Encoding" },
    FirstChar: 65,
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    LastChar: 96,
    Subtype: "Type3",
    ToUnicode: quote,
    Type: "Font",
    Widths: Array.from({ length: 32 }, () => 1000),
  });
  return onePage(
    doc,
    { Font: { T3: font } },
    "BT /T3 12 Tf 72 700 Td (A`A) Tj ET\n"
  );
}

test("hiddenText counts no lie in a font with no character map of its own", () => {
  const [page] = everyPage(type3Page());
  assert.equal(page.lies, 0, "a Type3 glyph reporting a quote");
  assert.deepEqual(page.hidden, []);
});

test("hiddenText takes hidden text drawn over hidden text, at any size", () => {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const bytes = onePage(
    doc,
    { Font: { F1: helv } },
    [
      "BT /F1 40 Tf 3 Tr 72 700 Td (O) Tj ET",
      "BT /F1 12 Tf 3 Tr 72 700 Td (O) Tj ET",
      "BT /F1 12 Tf 3 Tr 72 600 Td (Planted) Tj ET",
      "BT /F1 12 Tf 3 Tr 73 600 Td (Planted) Tj ET\n",
    ].join("\n")
  );
  const [page] = everyPage(bytes);
  assert.deepEqual(byFile(page), [
    { reason: "invisible", text: "O O" },
    { reason: "invisible", text: "Planted Planted" },
  ]);
  assert.equal(page.stuck, 0);
  assert.equal(page.probes.length, 16, "a probe for each hidden glyph");
  const left = afterProbes(normalizePdf(mupdf, bytes), 0, page.probes);
  assert.equal(left.trim(), "", "the probes take every hidden glyph");
});
