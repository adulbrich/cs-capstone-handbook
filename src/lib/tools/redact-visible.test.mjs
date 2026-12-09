import assert from "node:assert/strict";
import { test } from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import * as mupdf from "mupdf";
import {
  buildFixture,
  buildFormAnswers,
  buildHidden,
  buildScanned,
  buildSlides,
  buildUnreachable,
  KEPT,
  STUDENT,
} from "./redact-pdf.fixture.mjs";
import { normalizePdf, openPdf, readPage, redactPdf } from "./redact-pdf.mjs";
import { drawnAsOther, hiddenText, movedLetters } from "./redact-visible.mjs";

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
  // buildHidden page 1, whose mode 7 text the pixels name, is PAGE_ONE.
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
  assert.deepEqual(blank, {
    hidden: [],
    letters: 0,
    lies: 0,
    probes: [],
    stuck: 0,
  });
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

test("hiddenText judges text by the alpha of the paint its render mode uses, so an outline over a transparent fill shows", () => {
  // MuPDF gives a fill its fill alpha and a stroke its stroke alpha, and
  // draws mode 2 text as both.
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const [page] = everyPage(
    onePage(
      doc,
      {
        ExtGState: { Fill0: { ca: 0 }, Stroke0: { CA: 0 } },
        Font: { F1: helv },
      },
      [
        "q /Fill0 gs BT /F1 24 Tf 1 Tr 72 700 Td (Outlined) Tj ET Q",
        "q /Fill0 gs BT /F1 24 Tf 2 Tr 72 600 Td (Outlined) Tj ET Q",
        "q /Stroke0 gs BT /F1 24 Tf 1 Tr 72 500 Td (Stroked) Tj ET Q",
        "q /Stroke0 gs BT /F1 24 Tf 72 400 Td (Filled) Tj ET Q\n",
      ].join("\n")
    )
  );
  assert.deepEqual(lines(page), [["Stroked", "transparent"]]);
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

/** A page's hidden lines as `[text, reason]`, in drawing order. */
const lines = ({ hidden }) => hidden.map(({ text, reason }) => [text, reason]);

test("hiddenText ends a hidden line where the next hidden glyph starts more than an em along the baseline past it", () => {
  const [form] = everyPage(buildFormAnswers(mupdf));
  assert.deepEqual(lines(form), [
    [STUDENT.first, "layer"],
    ["Monday", "layer"],
  ]);
  const [, date] = form.hidden;
  assert.ok(
    date.box[0] > 340,
    "the second answer's box starts at its own letters"
  );
});

/** The hidden lines of `buildHidden` page 1, as `lines` gives them. */
const PAGE_ONE = [
  ["Transparent Ottoline", "transparent"],
  ["Tiny Ottoline", "tiny"],
  ["Covered Quillfeather", "covered"],
  ["Clipped Ottoline", "clipped"],
  ["Unused", "invisible"],
  ["White Ottoline", "color"],
];

test("hiddenText finds by its pixels what is the same color as behind it, covered, or clipped", () => {
  const [cases] = everyPage(buildHidden(mupdf));
  assert.deepEqual(lines(cases), PAGE_ONE);
  const [fixture] = everyPage(buildFixture(mupdf));
  assert.ok(
    lines(fixture).some(
      ([text, reason]) => text === "White Quillfeather" && reason === "color"
    ),
    JSON.stringify(lines(fixture))
  );
});

test("hiddenText keeps faded text, text drawn through a clip, a transparent copy on visible text, and text in a mask or pattern", () => {
  const bytes = buildHidden(mupdf);
  const [cases] = everyPage(bytes);
  const drawn = readPage(mupdf, openPdf(mupdf, normalizePdf(mupdf, bytes)), 0);
  for (const words of [
    "Visible line",
    "Faded but readable",
    "Picture",
    "Lantern Rover",
  ]) {
    const shows = lineBox(drawn, words);
    for (const { box, text } of cases.hidden) {
      assert.ok(!overlap(box, shows), `"${text}" on "${words}"`);
    }
  }
  assert.deepEqual(everyPage(buildUnreachable(mupdf)).map(lines), [[], []]);
  assert.deepEqual(lines(everyPage(buildFixture(mupdf))[1]), [], "rotated");
  assert.deepEqual(everyPage(buildSlides(mupdf)).map(lines), [
    [],
    [["Demo of the parser by Ottoline", "covered"]],
  ]);
});

test("hiddenText's probes take exactly the hidden glyphs", () => {
  const bytes = buildHidden(mupdf);
  const [cases] = everyPage(bytes);
  const normalized = normalizePdf(mupdf, bytes);
  const squeeze = (text) => text.replaceAll(/\s/gu, "");
  const before = squeeze(readPage(mupdf, openPdf(mupdf, normalized), 0).text);
  const left = PAGE_ONE.reduce((text, [words]) => {
    assert.ok(text.includes(squeeze(words)), `"${words}" is read`);
    return text.replace(squeeze(words), "");
  }, before);
  assert.equal(squeeze(afterProbes(normalized, 0, cases.probes)), left);
});

/**
 * A page of text under shadings and masks: "Shaded", then a shading clipped
 * over it; "Pale", white, then the same shading clipped elsewhere; "Masked",
 * white, then a fill through a soft mask whose own drawing covers the page.
 */
function shadedPage() {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const shading = doc.addObject({
    ColorSpace: "DeviceRGB",
    Coords: [0, 0, 612, 0],
    Extend: [true, true],
    Function: {
      C0: [0.6, 0.7, 0.9],
      C1: [0.3, 0.4, 0.6],
      Domain: [0, 1],
      FunctionType: 2,
      N: 1,
    },
    ShadingType: 2,
  });
  const mask = doc.addStream("1 g 0 0 612 792 re f\n", {
    BBox: [0, 0, 612, 792],
    Group: { CS: "DeviceGray", S: "Transparency" },
    Subtype: "Form",
    Type: "XObject",
  });
  return onePage(
    doc,
    {
      ExtGState: { GS1: { SMask: { G: mask, S: "Luminosity", Type: "Mask" } } },
      Font: { F1: helv },
      Shading: { Sh0: shading },
    },
    [
      "BT /F1 12 Tf 72 700 Td (Shaded) Tj ET",
      "q 60 690 200 30 re W n /Sh0 sh Q",
      "1 1 1 rg BT /F1 12 Tf 72 600 Td (Pale) Tj ET 0 g",
      "q 300 100 100 30 re W n /Sh0 sh Q",
      "1 1 1 rg BT /F1 12 Tf 72 500 Td (Masked) Tj ET 0 g",
      "q /GS1 gs 300 300 100 30 re f Q\n",
    ].join("\n")
  );
}

test("hiddenText names text covered by a shading by the shading's clip, and a mask's own drawing covers nothing", () => {
  assert.deepEqual(lines(everyPage(shadedPage())[0]), [
    ["Shaded", "covered"],
    ["Pale", "color"],
    ["Masked", "color"],
  ]);
});

test("hiddenText leaves a shading's references to MuPDF when garbage collection takes the device's wrapper", async () => {
  // mupdf.js 1.28.6 hands a device's fillShade a Shade wrapper that took no
  // reference of its own, so its finalizer, run by garbage collection, would
  // drop one it never took and corrupt MuPDF's memory.
  v8.setFlagsFromString("--expose-gc");
  const collectGarbage = vm.runInNewContext("gc");
  const bytes = shadedPage();
  const normalized = normalizePdf(mupdf, bytes);
  for (let round = 0; round < 40; round += 1) {
    const source = openPdf(mupdf, bytes);
    const doc = openPdf(mupdf, normalized);
    assert.deepEqual(
      lines(hiddenText(mupdf, { bytes: normalized, doc, source }, 0)),
      [
        ["Shaded", "covered"],
        ["Pale", "color"],
        ["Masked", "color"],
      ]
    );
    source.destroy();
    doc.destroy();
    collectGarbage();
    // biome-ignore lint/performance/noAwaitInLoops: each round lets the finalizers of the one before it run.
    await new Promise((resolve) => setTimeout(resolve, 5));
    mupdf.emptyStore();
  }
});

test("hiddenText finds white text under visible text drawn 4 pt higher", () => {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const [page] = everyPage(
    onePage(
      doc,
      { Font: { F1: helv } },
      [
        "1 1 1 rg BT /F1 12 Tf 72 700 Td (Under) Tj ET 0 g",
        "BT /F1 12 Tf 72 704 Td (Above) Tj ET\n",
      ].join("\n")
    )
  );
  assert.deepEqual(lines(page), [["Under", "color"]]);
});

test("hiddenText keeps a glyph with no advance, whose box holds no pixel", () => {
  const doc = new mupdf.PDFDocument();
  const mark = doc.addStream("0 0 0 0 600 700 d1 0 0 600 700 re f", {});
  const font = doc.addObject({
    CharProcs: { acute: mark },
    Encoding: { Differences: [65, "acute"], Type: "Encoding" },
    FirstChar: 65,
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    LastChar: 65,
    Subtype: "Type3",
    Type: "Font",
    Widths: [0],
  });
  const [page] = everyPage(
    onePage(doc, { Font: { T3: font } }, "BT /T3 12 Tf 72 700 Td (A) Tj ET\n")
  );
  assert.deepEqual(page.hidden, []);
});

test("hiddenText judges a Type3 glyph drawn as its own shape by its pixels", () => {
  // A d0 glyph that sets no color reaches the device as ignored text, its
  // shape drawn beside it as a path, as mode 3 text does without the path.
  const doc = new mupdf.PDFDocument();
  const shape = doc.addStream("1000 0 d0 0 0 600 700 re f", {});
  const font = doc.addObject({
    CharProcs: { a: shape },
    Encoding: { Differences: [65, "a"], Type: "Encoding" },
    FirstChar: 65,
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    LastChar: 65,
    Subtype: "Type3",
    Type: "Font",
    Widths: [1000],
  });
  const [page] = everyPage(
    onePage(
      doc,
      { Font: { T3: font } },
      [
        "BT /T3 24 Tf 72 700 Td (AAAA) Tj ET",
        "BT /T3 24 Tf 3 Tr 72 600 Td (AA) Tj ET\n",
      ].join("\n")
    )
  );
  assert.deepEqual(lines(page), [["aa", "invisible"]]);
});

test("hiddenText never counts a no-break or zero-width space set apart from other ink", () => {
  const doc = new mupdf.PDFDocument();
  const nbsp = doc.addStream(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Nbsp def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <20> <00A0> <A0> <200B> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
    {}
  );
  const font = doc.addObject({
    BaseFont: "Helvetica",
    Encoding: "WinAnsiEncoding",
    Subtype: "Type1",
    ToUnicode: nbsp,
    Type: "Font",
  });
  const [page] = everyPage(
    onePage(
      doc,
      { Font: { F1: font } },
      "BT /F1 12 Tf 72 700 Td (Two) Tj 30 0 Td ( ) Tj 30 0 Td (words) Tj 40 0 Td <A0> Tj ET\n"
    )
  );
  assert.deepEqual(page.hidden, []);
});

/** A page of black "Plain text" and `content`, in Helvetica as F1. */
function helveticaPage(content) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  return onePage(
    doc,
    { Font: { F1: helv } },
    `BT /F1 12 Tf 72 740 Td (Plain text) Tj ET\n${content}\n`
  );
}

test("hiddenText keeps every letter of a faint line whose call shows, thin ones included", () => {
  const [faint] = everyPage(
    helveticaPage(
      "0.92 g BT /F1 7 Tf 72 700 Td (Faint line i l - . ,) Tj ET 0 g"
    )
  );
  assert.deepEqual(faint.hidden, []);
  assert.deepEqual(faint.probes, []);
  const [paler] = everyPage(
    helveticaPage(
      "0.95 g BT /F1 7 Tf 72 700 Td (Faint line i l - . ,) Tj ET 0 g"
    )
  );
  assert.deepEqual(lines(paler), [["Faint line i l - . ,", "color"]]);
});

test("hiddenText gives no probe that takes a space of a call that shows, so an invisible letter inside one is stuck", () => {
  // An "i" centered in the space of "Shown words here", whose removal would
  // move "words here" left by the space's width; the same "i" in white on an
  // empty spot of the line; and in white 6 pt above the line, where its
  // middle touches the space and its upper quarter point clears it.
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const line = "BT /F1 12 Tf 72 700 Td (Shown words here) Tj ET\n";
  const x = 72 + 36.684 + (3.336 - 2.664) / 2;
  for (const content of [
    `${line}BT /F1 12 Tf 3 Tr ${x} 700 Td (i) Tj ET\n`,
    `${line}q 1 1 1 rg BT /F1 12 Tf 300 700 Td (i) Tj ET Q\n`,
    `${line}q 1 1 1 rg BT /F1 12 Tf ${x} 706 Td (i) Tj ET Q\n`,
  ]) {
    doc.insertPage(
      -1,
      doc.addPage([0, 0, 612, 792], 0, { Font: { F1: helv } }, content)
    );
  }
  const buffer = doc.saveToBuffer("");
  const [inSpace, apart, above] = everyPage(buffer.asUint8Array().slice());
  buffer.destroy();
  assert.deepEqual(lines(inSpace), [["i", "invisible"]]);
  assert.deepEqual([inSpace.probes.length, inSpace.stuck], [0, 1]);
  for (const page of [apart, above]) {
    assert.deepEqual(lines(page), [["i", "color"]]);
    assert.deepEqual([page.probes.length, page.stuck], [1, 0]);
  }
});

test("hiddenText names only the covered word of a call half under a later white box", () => {
  const [page] = everyPage(
    helveticaPage(
      "BT /F1 12 Tf 72 700 Td (Shown Covered) Tj ET 1 g 110 690 100 30 re f 0 g"
    )
  );
  assert.deepEqual(lines(page), [["Covered", "covered"]]);
});

test("hiddenText keeps the color verdict of letters of a shown call that sit on another background", () => {
  const [page] = everyPage(
    helveticaPage(
      "0 g 66 694 85 20 re f 1 g BT /F1 12 Tf 72 700 Td (Shown on dark planted on white) Tj ET 0 g"
    )
  );
  assert.deepEqual(lines(page), [["planted on white", "color"]]);
});

/**
 * A file of one page per show in `shows`, each in 12 pt Helvetica from
 * (72, 700), its baseline at y 92 in page space.
 */
function showsFile(shows) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  for (const show of shows) {
    doc.insertPage(
      -1,
      doc.addPage(
        [0, 0, 612, 792],
        0,
        { Font: { F1: helv } },
        `BT /F1 12 Tf 72 700 Td ${show} ET\n`
      )
    );
  }
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** "Quill" on those lines, x 112.02 to 136.02, in page space. */
const QUILL = [111.5, 82, 135.8, 95];
/** "Quillfeather" on those lines, x 112.02 to 173.38. */
const QUILLFEATHER = [111.5, 82, 173.2, 95];
/** The "u" of "Quill" on those lines, x 121.36 to 128.03. */
const QUILL_U = [121.5, 82, 127.9, 95];

test("movedLetters finds the letters a removal moved partway into a TJ string or before more of its word, and none where a Tj loses whole words", () => {
  // MuPDF 1.28.6 drops the first removed glyph's width, so the rest of the
  // line moves left by it, when it removes glyphs partway into a TJ string,
  // by the "Q" here, or, in a Tj, glyphs that more letters of their word
  // follow, by the "u" of "Quill" in the last one. A Tj that loses whole
  // words keeps its line. The "a" of "and" and the "h" of "Shown" are
  // letters "Quillfeather" has too, removed with it, so a kept letter is
  // matched by its spot as well.
  const before = normalizePdf(
    mupdf,
    showsFile([
      "[(Shown Quill Shown)] TJ",
      "(Shown Quill Shown) Tj",
      "(Shown Quillfeather and Shown) Tj",
      "[(Shown Quillfeather and Shown)] TJ",
      "(Shown Quill Shown) Tj",
    ])
  );
  const boxes = [QUILL, QUILL, QUILLFEATHER, QUILLFEATHER, QUILL_U];
  const source = openPdf(mupdf, before);
  const redacted = openPdf(
    mupdf,
    redactPdf(
      mupdf,
      before,
      boxes.map((box) => ({ boxes: [box] }))
    )
  );
  assert.deepEqual(
    boxes.map((box, index) =>
      movedLetters(mupdf, source, redacted, index, [box])
    ),
    [true, false, false, true, true]
  );
  assert.equal(
    movedLetters(mupdf, source, redacted, 1, []),
    true,
    "a letter lost outside every area"
  );
  const unchanged = openPdf(mupdf, redactPdf(mupdf, before, []));
  assert.deepEqual(
    boxes.map((_, index) => movedLetters(mupdf, source, unchanged, index, [])),
    [false, false, false, false, false]
  );
});
