import assert from "node:assert/strict";
import { test } from "node:test";
import * as mupdf from "mupdf";
import { isSideways, textBoxes } from "./redact-boxes.mjs";
import { findMatches, holdsOnly, unmatchedText } from "./redact-match.mjs";
import {
  buildFixture,
  buildHidden,
  buildPhoto,
  buildScanned,
  buildSlides,
  buildUnreachable,
  KEPT,
  STUDENT,
  withThumbnail,
} from "./redact-pdf.fixture.mjs";
import {
  isScannedPage,
  normalizePdf,
  openPdf,
  RedactError,
  readPage,
  redactPdf,
  renderPage,
  stripJpeg,
} from "./redact-pdf.mjs";
import { buildTerms } from "./redact-roster.mjs";
import { hiddenText } from "./redact-visible.mjs";

const terms = buildTerms(
  [
    {
      ids: [STUDENT.id],
      logins: [STUDENT.login],
      names: [`${STUDENT.last}, ${STUDENT.first}`],
    },
  ],
  ""
);
const dictionary = new Set();
const SECRETS = [STUDENT.first, STUDENT.last, "quillfeo", STUDENT.id];

const fixture = buildFixture(mupdf);
const normalized = normalizePdf(mupdf, fixture);

/** Every page's text, read unclipped from a fresh open of `bytes`. */
function allText(bytes) {
  const doc = openPdf(mupdf, bytes);
  return Array.from(
    { length: doc.countPages() },
    (_, i) => readPage(mupdf, doc, i).text
  );
}

/** Every object of `bytes` as text: dictionaries and decoded streams. */
function allObjects(bytes) {
  const doc = openPdf(mupdf, bytes);
  const parts = [doc.getTrailer().toString()];
  for (let num = 1; num < doc.countObjects(); num += 1) {
    const ref = doc.newIndirect(num);
    parts.push(ref.resolve().toString());
    if (ref.isStream()) {
      parts.push(
        new TextDecoder("latin1").decode(ref.readStream().asUint8Array())
      );
    }
  }
  return parts.join("\n");
}

/** A plan boxing every match the PDF's own text gives, page by page. */
function textMatchBoxes(bytes) {
  const doc = openPdf(mupdf, bytes);
  return Array.from({ length: doc.countPages() }, (_, i) => {
    const page = readPage(mupdf, doc, i);
    return {
      boxes: textBoxes(page, findMatches(page.text, terms, dictionary)),
    };
  });
}

/** One rendered pixel's gray value, decoded from the PNG with MuPDF. */
function pixelAt(rendered, x, y) {
  const pixmap = new mupdf.Image(rendered.png).toPixmap();
  const stride = pixmap.getStride();
  const n = pixmap.getNumberOfComponents() + pixmap.getAlpha();
  return pixmap.getPixels()[y * stride + x * n];
}

test("openPdf refuses a PDF behind a password and bytes that are no PDF", () => {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 100, 100], 0, {}, ""));
  const locked = doc
    .saveToBuffer("encrypt=aes-256,user-password=a,owner-password=b")
    .asUint8Array()
    .slice();
  assert.throws(
    () => openPdf(mupdf, locked),
    (error) => error instanceof RedactError && error.code === "password"
  );
  assert.throws(
    () => openPdf(mupdf, new TextEncoder().encode("not a pdf")),
    (error) => error instanceof RedactError
  );
});

test("normalizePdf shows hidden layers, uncrops, and draws annotations into the page", () => {
  const before = allText(fixture).join("");
  assert.ok(!before.includes(`Layer ${STUDENT.last}`));
  assert.ok(!before.includes(`Reviewed with ${STUDENT.first}`));
  const text = allText(normalized);
  assert.ok(text[3].includes(`Layer ${STUDENT.last}`));
  assert.ok(text[0].includes(`Reviewed with ${STUDENT.first}`));
  assert.ok(text[0].includes(`${STUDENT.last}\n`), "the form field's value");
  assert.ok(text[0].includes("Xyzzy"), "the glyphs, not their actual text");
  assert.ok(!allObjects(redactPdf(mupdf, normalized, [])).includes("Actual"));
  const doc = openPdf(mupdf, normalized);
  assert.deepEqual(doc.loadPage(2).getBounds(), [0, 0, 612, 792]);
  assert.equal(doc.loadPage(0).getWidgets().length, 0);
});

test("readPage gives each text unit a quad and each line break a zero quad", () => {
  const doc = openPdf(mupdf, normalized);
  const page = readPage(mupdf, doc, 1);
  assert.equal(page.quads.length, page.text.length * 8);
  assert.deepEqual(page.bounds, [0, 0, 792, 612]);
  const at = page.text.indexOf(STUDENT.first);
  const quad = page.quads.subarray(at * 8, at * 8 + 8);
  assert.ok(quad.some((v) => v !== 0));
  for (const [i, v] of quad.entries()) {
    assert.ok(v >= 0 && v <= (i % 2 === 0 ? 792 : 612), `quad ${i} is ${v}`);
  }
  const lineBreak = page.text.indexOf("\n");
  assert.ok(
    page.quads.subarray(lineBreak * 8, lineBreak * 8 + 8).every((v) => v === 0)
  );
});

test("readPage notes text drawn inside a soft mask or a tiling pattern", () => {
  const doc = openPdf(mupdf, normalizePdf(mupdf, buildUnreachable(mupdf)));
  for (const index of [0, 1]) {
    const page = readPage(mupdf, doc, index);
    assert.ok(
      page.text.includes(STUDENT.first),
      `page ${index} reads the name`
    );
    assert.equal(page.unreachableText, true, `page ${index}`);
  }
  const plain = openPdf(mupdf, normalized);
  for (let i = 0; i < plain.countPages(); i += 1) {
    assert.equal(readPage(mupdf, plain, i).unreachableText, false, `page ${i}`);
  }
});

test("normalizePdf writes plain each Type3 font written inside a resource dictionary, through a cycle", () => {
  const doc = new mupdf.PDFDocument();
  // The page's resources, an object of their own, are also each font's.
  const resources = doc.addObject({
    Properties: { P1: { Alt: `(${STUDENT.id})` } },
  });
  const type3 = (name) => ({
    CharProcs: {
      a: doc.addStream(
        `1000 0 0 0 1000 1000 d1 /Span <</ActualText (${name})>> BDC 0 0 800 800 re f EMC`,
        {}
      ),
    },
    Encoding: { Differences: [97, "a"], Type: "Encoding" },
    FirstChar: 97,
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    LastChar: 97,
    Resources: resources,
    Subtype: "Type3",
    Type: "Font",
    Widths: [1000],
  });
  resources.put("Font", {
    T3: type3(STUDENT.first),
    T4: type3(STUDENT.last),
  });
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      resources,
      "BT /T3 12 Tf 72 650 Td (aaa) Tj /T4 12 Tf (aaa) Tj ET"
    )
  );
  const buffer = doc.saveToBuffer("");
  const out = allObjects(normalizePdf(mupdf, buffer.asUint8Array().slice()));
  buffer.destroy();
  assert.ok(out.includes("/Span BMC"), "the glyphs' tag stays");
  for (const secret of [STUDENT.first, STUDENT.last, STUDENT.id]) {
    assert.ok(!out.includes(secret), `${secret} in the file`);
  }
});

test("normalizePdf and readPage take a resource entry that is no dictionary", () => {
  const doc = new mupdf.PDFDocument();
  const missing = doc.newIndirect(9999, 0);
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      {
        ExtGState: { G1: missing, G2: doc.newNull(), G3: 5 },
        Font: {
          F1: doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin"),
          F2: doc.newNull(),
          F3: doc.newName("Helvetica"),
        },
        XObject: { X1: missing, X2: 5 },
      },
      "BT /F1 12 Tf 72 700 Td (A short report) Tj ET"
    )
  );
  const buffer = doc.saveToBuffer("");
  const out = openPdf(
    mupdf,
    normalizePdf(mupdf, buffer.asUint8Array().slice())
  );
  buffer.destroy();
  const read = readPage(mupdf, out, 0);
  assert.equal(read.text.trim(), "A short report");
  assert.equal(read.unreachableText, false);
});

test("redactPdf removes every match the text gives and keeps the other words", () => {
  const out = redactPdf(mupdf, normalized, textMatchBoxes(normalized));
  const text = allText(out).join("\n");
  for (const secret of SECRETS) {
    assert.ok(!text.includes(secret), `${secret} in the text`);
  }
  for (const word of KEPT) {
    assert.ok(text.includes(word), `${word} kept`);
  }
});

/**
 * A page of `lines` in 12 pt Helvetica at 14.4 pt leading, the first at
 * text matrix `matrix`.
 */
function linesPdf(lines, matrix = "1 0 0 1 72 700") {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const shown = lines.map((line) => `(${line}) Tj`).join(" T* ");
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv } },
      `BT /F1 12 Tf 14.4 TL ${matrix} Tm ${shown} ET`
    )
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** The lines of text left on the first page of `bytes`. */
const linesLeft = (bytes) =>
  allText(bytes)[0]
    .split("\n")
    .filter((line) => line.trim() !== "");

const THREE_LINES = [
  "Display your query output",
  `${STUDENT.first} wrote the parser`,
  "Highlight the table",
];

test("redactPdf takes a name's text and leaves the lines above and below whole", () => {
  const bytes = linesPdf(THREE_LINES);
  assert.deepEqual(linesLeft(redactPdf(mupdf, bytes, textMatchBoxes(bytes))), [
    "Display your query output",
    " wrote the parser",
    "Highlight the table",
  ]);
});

test("redactPdf takes all the text a whole box touches", () => {
  const bytes = linesPdf(THREE_LINES);
  // A thin box from the first line's descenders into the second's capitals.
  const plan = [{ boxes: [], whole: [[72, 93, 300, 99]] }];
  assert.deepEqual(linesLeft(redactPdf(mupdf, bytes, plan)), [
    "Highlight the table",
  ]);
});

test("isSideways finds a turned name, which its band leaves pieces of and a whole box removes", () => {
  const bytes = linesPdf([`${STUDENT.first} wrote it`], "0 1 -1 0 300 300");
  const page = readPage(mupdf, openPdf(mupdf, bytes), 0);
  const matches = findMatches(page.text, terms, dictionary);
  assert.deepEqual(
    matches.map((match) => isSideways(page, match)),
    [true]
  );
  const level = readPage(mupdf, openPdf(mupdf, linesPdf(THREE_LINES)), 0);
  assert.deepEqual(
    findMatches(level.text, terms, dictionary).map((m) => isSideways(level, m)),
    [false]
  );
  const kept = unmatchedText(page.text, matches);
  const textAfter = (plan) =>
    readPage(mupdf, openPdf(mupdf, redactPdf(mupdf, bytes, [plan])), 0).text;
  const boxes = textBoxes(page, matches);
  assert.equal(holdsOnly(textAfter({ boxes }), kept), false);
  const whole = textAfter({ boxes: [], whole: boxes });
  assert.equal(holdsOnly(whole, kept), true);
  assert.deepEqual(whole.trim(), "wrote it");
});

test("redactPdf leaves no name in any object, stream, or attached file", () => {
  const source = allObjects(normalized);
  for (const secret of SECRETS) {
    assert.ok(source.includes(secret), `${secret} not in the source`);
  }
  const out = redactPdf(mupdf, normalized, textMatchBoxes(normalized));
  const objects = allObjects(out);
  for (const secret of SECRETS) {
    assert.ok(!objects.includes(secret), `${secret} in an object`);
  }
  const doc = openPdf(mupdf, out);
  const root = doc.getTrailer().get("Root");
  for (const key of [
    "AcroForm",
    "Metadata",
    "Names",
    "OCProperties",
    "Outlines",
  ]) {
    assert.ok(root.get(key).isNull(), `catalog keeps ${key}`);
  }
  assert.ok(doc.getTrailer().get("Info").isNull());
  for (let i = 0; i < doc.countPages(); i += 1) {
    assert.ok(doc.findPage(i).get("Annots").isNull(), `page ${i} keeps Annots`);
  }
});

test("redactPdf drops an image no page draws", () => {
  const out = redactPdf(mupdf, normalized, textMatchBoxes(normalized));
  const doc = openPdf(mupdf, out);
  let images = 0;
  for (let num = 1; num < doc.countObjects(); num += 1) {
    if (doc.newIndirect(num).resolve().get("Subtype").toString() === "/Image") {
      images += 1;
    }
  }
  assert.equal(images, 1);
});

test("redactPdf erases image pixels under a box and only there", () => {
  // The image fills 72 to 272 across and 192 to 292 down, in points.
  const boxes = [{ boxes: [[100, 200, 140, 240]] }];
  const out = redactPdf(mupdf, normalized, boxes, { blackBoxes: false });
  const before = renderPage(mupdf, openPdf(mupdf, normalized), 0, 72);
  const after = renderPage(mupdf, openPdf(mupdf, out), 0, 72);
  assert.equal(pixelAt(before, 120, 220), 128);
  assert.notEqual(pixelAt(after, 120, 220), 128);
  assert.equal(pixelAt(after, 200, 270), 128);
});

/** `hiddenText`'s probes for page `index` of `bytes`, as the tool opens a file. */
function probesOf(bytes, index) {
  const source = openPdf(mupdf, bytes);
  const kept = normalizePdf(mupdf, bytes);
  const doc = openPdf(mupdf, kept);
  return hiddenText(mupdf, { bytes: kept, doc, source }, index).probes;
}

test("redactPdf removes a kept page's hidden text in place, and keeps its pictures and its visible text", () => {
  const hidden = normalizePdf(mupdf, buildHidden(mupdf));
  const out = redactPdf(mupdf, hidden, [
    { hidden: probesOf(buildHidden(mupdf), 0) },
  ]);
  const [text] = allText(out);
  for (const word of ["Visible line", "Faded but readable", "Lantern Rover"]) {
    assert.ok(text.includes(word), `${word} lost`);
  }
  for (const word of [
    "Transparent",
    "Tiny",
    "Covered",
    "Clipped",
    "Unused",
    "White",
  ]) {
    assert.ok(!text.includes(word), `${word} kept`);
  }
  const cover = (bytes) => readPage(mupdf, openPdf(mupdf, bytes), 0).imageCover;
  assert.ok(cover(hidden) > 0);
  assert.equal(cover(out), cover(hidden));
});

test("redactPdf still boxes a name drawn in hidden text", () => {
  const page = readPage(mupdf, openPdf(mupdf, normalized), 0);
  const matches = findMatches(page.text, terms, dictionary).filter((m) =>
    page.text.slice(m.start, m.end).includes(STUDENT.last)
  );
  const [box] = textBoxes(
    page,
    matches.filter((m) => page.text.slice(0, m.start).endsWith("White "))
  );
  assert.ok(box, "no match box for the white name");
  const out = redactPdf(mupdf, normalized, [
    { boxes: [box], hidden: probesOf(fixture, 0) },
  ]);
  const rendered = renderPage(mupdf, openPdf(mupdf, out), 0, 72);
  const [x0, y0, x1, y1] = box;
  const x = Math.round((x0 + x1) / 2 - rendered.x);
  const y = Math.round((y0 + y1) / 2 - rendered.y);
  assert.equal(pixelAt(rendered, x, y), 0);
  assert.ok(!allText(out)[0].includes(`White ${STUDENT.last}`));
});

test("redactPdf draws a black box unless told not to", () => {
  const boxes = [{ boxes: [[300, 300, 400, 340]] }];
  const boxed = renderPage(
    mupdf,
    openPdf(mupdf, redactPdf(mupdf, normalized, boxes)),
    0,
    72
  );
  const bare = renderPage(
    mupdf,
    openPdf(mupdf, redactPdf(mupdf, normalized, boxes, { blackBoxes: false })),
    0,
    72
  );
  assert.equal(pixelAt(boxed, 350, 320), 0);
  assert.equal(pixelAt(bare, 350, 320), 255);
});

test("renderPage reports the size and origin a pixel maps back through", () => {
  const doc = openPdf(mupdf, normalized);
  const rotated = renderPage(mupdf, doc, 1, 144);
  assert.deepEqual(
    [rotated.width, rotated.height, rotated.x, rotated.y, rotated.scale],
    [1584, 1224, 0, 0, 2]
  );
});

const scanned = normalizePdf(mupdf, buildScanned(mupdf));

test("isScannedPage reads a page's image cover and its text layer", () => {
  const doc = openPdf(mupdf, normalized);
  const text = readPage(mupdf, doc, 0);
  assert.ok(text.imageCover > 0.04 && text.imageCover < 0.05);
  assert.equal(isScannedPage(text), false);
  assert.equal(isScannedPage(readPage(mupdf, doc, 1)), false, "no image");
  const scan = openPdf(mupdf, scanned);
  const layered = readPage(mupdf, scan, 0);
  assert.equal(layered.imageCover, 1);
  assert.equal(layered.glyphsShown, 0, "the layer is invisible");
  assert.ok(layered.text.includes(STUDENT.first), "the hidden layer");
  assert.equal(isScannedPage(layered), true);
  assert.equal(isScannedPage(readPage(mupdf, scan, 1)), true);
});

test("isScannedPage tells a slide over its background from a scan over its text", () => {
  const slides = openPdf(mupdf, normalizePdf(mupdf, buildSlides(mupdf)));
  const slide = readPage(mupdf, slides, 0);
  const covered = readPage(mupdf, slides, 1);
  assert.equal(slide.imageCover, 1);
  assert.ok(slide.glyphsShown > 20, `${slide.glyphsShown} glyphs shown`);
  assert.equal(isScannedPage(slide), false);
  assert.equal(covered.glyphsShown, 0);
  assert.ok(covered.text.includes(STUDENT.first), "read under the scan");
  assert.equal(isScannedPage(covered), true);
});

const ocrWord = (text, x0, redact) => ({
  box: [x0, 100, x0 + text.length * 7, 116],
  redact,
  text,
});

test("redactPdf rebuilds a scanned page as text, a box where each name was", () => {
  const lines = [
    [
      ocrWord("Scanned", 72, false),
      ocrWord("by", 130, false),
      ocrWord(STUDENT.first, 150, true),
    ],
    [{ ...ocrWord("Jos\u00e9\u2019s", 72, false), box: [72, 130, 120, 146] }],
  ];
  const out = redactPdf(mupdf, scanned, [{ rebuild: lines }, { rebuild: [] }]);
  const doc = openPdf(mupdf, out);
  const page = readPage(mupdf, doc, 0);
  assert.ok(page.text.includes("Scanned"));
  assert.ok(page.text.includes("Jos\u00e9\u2019s"));
  assert.ok(!page.text.includes(STUDENT.first));
  assert.equal(page.imageCover, 0);
  const first = page.quads.subarray(page.text.indexOf("Scanned") * 8);
  assert.ok(Math.abs(first[0] - 72) < 1, `starts at ${first[0]}`);
  assert.ok(first[1] > 95 && first[5] < 121, "within its line");
  assert.ok(!allObjects(out).includes(STUDENT.first));
  assert.equal(readPage(mupdf, doc, 1).text, "");
  const rendered = renderPage(mupdf, doc, 0, 72);
  assert.equal(pixelAt(rendered, 175, 108), 0);
});

test("redactPdf keeps a rebuilt page's size, and nothing of it that a kept page's resource points at", () => {
  const built = new mupdf.PDFDocument();
  const font = built.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const page = (content, resources, keys = {}) =>
    built.addObject({
      Contents: built.addStream(
        Uint8Array.from(content, (char) => char.charCodeAt(0)),
        {}
      ),
      MediaBox: [0, 0, 612, 792],
      Resources: { Font: { F1: font }, ...resources },
      Type: "Page",
      ...keys,
    });
  const line = (text) => `BT /F1 12 Tf 72 700 Td (${text}) Tj ET`;
  const rebuilt = page(
    line(`Reviewed by ${STUDENT.first}`),
    {},
    {
      MediaBox: [0, 0, 595, 842],
      Rotate: 90,
    }
  );
  const gs = built.addObject({ Back: rebuilt, CA: 1, Type: "ExtGState" });
  built.insertPage(
    -1,
    page(`/GS1 gs ${line("Sprint notes")}`, { ExtGState: { GS1: gs } })
  );
  built.insertPage(-1, rebuilt);
  const source = normalizePdf(mupdf, built.saveToBuffer("").asUint8Array());
  const out = redactPdf(mupdf, source, [{ boxes: [] }, { rebuild: [] }]);
  assert.ok(
    readPage(mupdf, openPdf(mupdf, out), 0).text.includes("Sprint notes")
  );
  assert.ok(!allObjects(out).includes(STUDENT.first));
  assert.equal(allObjects(out).match(/\/Type\s*\/Pages\b/gu)?.length, 1);
  assert.deepEqual(
    [...openPdf(mupdf, out).loadPage(1).getBounds()],
    [0, 0, 842, 595]
  );
});

test("normalizePdf strips a JPEG's metadata, comment, and data after its end", () => {
  const photo = normalizePdf(mupdf, buildPhoto(mupdf));
  const text = new TextDecoder("latin1").decode(photo);
  assert.ok(!text.includes(STUDENT.last), "EXIF and the data after the end");
  assert.ok(!text.includes(STUDENT.first), "the comment");
  assert.ok(text.includes("JFIF"), "the JFIF header stays");
  const doc = openPdf(mupdf, photo);
  assert.ok(renderPage(mupdf, doc, 0, 72).png.length > 0, "the photo draws");
});

test("stripJpeg drops a JFIF segment that holds a thumbnail", () => {
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceRGB,
    [0, 0, 8, 8],
    false
  );
  pixmap.clear(128);
  const jpeg = withThumbnail(pixmap.asJPEG(90, false));
  const stripped = stripJpeg(jpeg);
  // The segment: two marker bytes and its length, 19.
  assert.equal(stripped.length, jpeg.length - 21);
  assert.notDeepEqual([...stripped.subarray(2, 4)], [0xff, 0xe0]);
});

test("stripJpeg returns a JPEG with nothing to strip, or a broken one, as it is", () => {
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceGray,
    [0, 0, 8, 8],
    false
  );
  pixmap.clear(128);
  const plain = pixmap.asJPEG(90, false);
  assert.equal(stripJpeg(plain), plain);
  const broken = new Uint8Array([0xff, 0xd8, 0x00, 0x01]);
  assert.equal(stripJpeg(broken), broken);
});

test("isScannedPage keeps a page with a small image and a few words", () => {
  const doc = openPdf(mupdf, normalizePdf(mupdf, buildPhoto(mupdf)));
  const page = readPage(mupdf, doc, 0);
  assert.ok(page.imageCover > 0 && page.imageCover < 0.01);
  assert.ok(page.glyphsShown < 20);
  assert.equal(isScannedPage(page), false);
});
