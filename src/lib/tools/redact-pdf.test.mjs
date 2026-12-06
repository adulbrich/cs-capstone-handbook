import assert from "node:assert/strict";
import { test } from "node:test";
import * as mupdf from "mupdf";
import { textBoxes } from "./redact-boxes.mjs";
import { findMatches } from "./redact-match.mjs";
import { buildFixture, KEPT, STUDENT } from "./redact-pdf.fixture.mjs";
import {
  normalizePdf,
  openPdf,
  RedactError,
  readPage,
  redactPdf,
  renderPage,
} from "./redact-pdf.mjs";
import { buildTerms } from "./redact-roster.mjs";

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
    (_, i) => readPage(doc, i).text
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

/** The boxes over every match the PDF's own text gives, page by page. */
function textMatchBoxes(bytes) {
  const doc = openPdf(mupdf, bytes);
  return Array.from({ length: doc.countPages() }, (_, i) => {
    const page = readPage(doc, i);
    return textBoxes(page, findMatches(page.text, terms, dictionary));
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
  const doc = openPdf(mupdf, normalized);
  assert.deepEqual(doc.loadPage(2).getBounds(), [0, 0, 612, 792]);
  assert.equal(doc.loadPage(0).getWidgets().length, 0);
});

test("readPage gives each text unit a quad and each line break a zero quad", () => {
  const doc = openPdf(mupdf, normalized);
  const page = readPage(doc, 1);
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
  const boxes = [[[100, 200, 140, 240]]];
  const out = redactPdf(mupdf, normalized, boxes, { blackBoxes: false });
  const before = renderPage(mupdf, openPdf(mupdf, normalized), 0, 72);
  const after = renderPage(mupdf, openPdf(mupdf, out), 0, 72);
  assert.equal(pixelAt(before, 120, 220), 128);
  assert.notEqual(pixelAt(after, 120, 220), 128);
  assert.equal(pixelAt(after, 200, 270), 128);
});

test("redactPdf draws a black box unless told not to", () => {
  const boxes = [[[300, 300, 400, 340]]];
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
