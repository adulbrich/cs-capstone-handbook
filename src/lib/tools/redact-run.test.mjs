import assert from "node:assert/strict";
import { test } from "node:test";
import * as mupdf from "mupdf";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { hiddenTextOf, initialReview, textSource } from "./redact-batch.mjs";
import { checkPdf } from "./redact-check.mjs";
import {
  buildComb,
  buildFixture,
  buildFormAnswers,
  buildHidden,
  buildNeedAppearances,
  buildScanned,
  buildType3Digits,
  buildUnreachable,
  KEPT,
  STUDENT,
  TYPED_ANSWER,
} from "./redact-pdf.fixture.mjs";
import {
  normalizePdf,
  openPdf,
  readPage,
  redactPdf,
  renderPage,
} from "./redact-pdf.mjs";
import { buildTerms } from "./redact-roster.mjs";
import {
  analyzeFile,
  finishFile,
  finishReviewed,
  foundBoxes,
  MAX_ROUNDS,
  OCR_DPI,
  pagesToRebuild,
  planFile,
} from "./redact-run.mjs";
import { hiddenText, movedPages, shiftedPages } from "./redact-visible.mjs";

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

/** `fn` made async, so a throw is a rejection, as from the worker. */
const later =
  (fn) =>
  (...args) =>
    Promise.resolve().then(() => fn(...args));

/** MuPDF in process, called as the page calls its worker; `renders` logs each render's dpi. */
function inProcess(renders = []) {
  const docs = new Map();
  const kept = new Map();
  return {
    close: later((key) => {
      docs.get(key)?.destroy();
      docs.delete(key);
      kept.delete(key);
    }),
    hidden: later((sourceKey, key, index) =>
      hiddenText(
        mupdf,
        {
          bytes: kept.get(key),
          doc: docs.get(key),
          source: docs.get(sourceKey),
        },
        index
      )
    ),
    normalize: later((bytes) => normalizePdf(mupdf, bytes)),
    open: later((key, bytes) => {
      const doc = openPdf(mupdf, bytes);
      docs.set(key, doc);
      kept.set(key, bytes);
      return doc.countPages();
    }),
    moved: later((before, after, pages) =>
      movedPages(mupdf, before, after, pages)
    ),
    read: later((key, index) => readPage(mupdf, docs.get(key), index)),
    redact: later((bytes, pages, options) =>
      redactPdf(mupdf, bytes, pages, options)
    ),
    render: later((key, index, dpi) => {
      renders.push(dpi);
      return renderPage(mupdf, docs.get(key), index, dpi);
    }),
    shifted: later((before, after, pages) =>
      shiftedPages(mupdf, before, after, pages)
    ),
  };
}

/**
 * OCR whose two readings give `lines` and `more` on every page it is
 * shown, counting the pages.
 */
function ocrSays(lines = [], more = []) {
  const ocr = {
    calls: 0,
    readings: later(() => {
      ocr.calls += 1;
      return structuredClone([lines, more]);
    }),
  };
  return ocr;
}

/** An OCR word at pixel `x0` on the line at pixel `y0`, at OCR_DPI. */
const word = (text, x0, y0 = 300) => ({
  bbox: { x0, x1: x0 + text.length * 40, y0, y1: y0 + 60 },
  text,
});

/** A line OCR reads on a scan, its words a third of an em apart. */
const SCANNED_LINE = [
  word("Scanned", 300),
  word("by", 600),
  word(STUDENT.first, 700),
];

const check = (bytes) =>
  checkPdf({
    bytes,
    dictionary,
    documentOptions: {
      standardFontDataUrl: new URL(
        "../../../node_modules/pdfjs-dist/standard_fonts/",
        import.meta.url
      ).pathname,
    },
    ocrImage: () => Promise.resolve(""),
    pdfjs,
    terms,
  });

const services = (ocr = ocrSays(), renders = []) => ({
  check,
  mu: inProcess(renders),
  ocr,
});

/** Every page's text in `bytes`, joined. */
function allText(bytes) {
  const doc = openPdf(mupdf, bytes);
  return Array.from(
    { length: doc.countPages() },
    (_, i) => readPage(mupdf, doc, i).text
  ).join("\n");
}

/**
 * A PDF of one 612 by 792 pt page per content stream in `contents`, each
 * with Helvetica as F1 and a mid-gray image as Im1.
 */
function pdfOf(...contents) {
  const doc = new mupdf.PDFDocument();
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceGray,
    [0, 0, 10, 10],
    false
  );
  pixmap.getPixels().fill(128);
  const resources = {
    Font: { F1: doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") },
    XObject: { Im1: doc.addImage(new mupdf.Image(pixmap)) },
  };
  for (const content of contents) {
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, content));
  }
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * OCR that reads `lanes` pages at once and finds nothing, each reading
 * held `hold(call)` milliseconds, 5 by default, so reads overlap and,
 * held unevenly, end out of order; `most` is the most under way at once,
 * `ended` the call numbers whose reading has ended, and `fail` the call
 * number whose reading rejects.
 */
function heldOcr(lanes, { fail = 0, hold = () => 5 } = {}) {
  const ocr = {
    calls: 0,
    ended: new Set(),
    lanes,
    most: 0,
    now: 0,
    async readings() {
      ocr.calls += 1;
      const call = ocr.calls;
      ocr.now += 1;
      ocr.most = Math.max(ocr.most, ocr.now);
      await new Promise((resolve) => setTimeout(resolve, hold(call)));
      ocr.now -= 1;
      ocr.ended.add(call);
      if (call === fail) {
        throw new Error("OCR failed");
      }
      return [[], []];
    },
  };
  return ocr;
}

/** The first reading held long, the rest short, so later pages end first. */
const firstHeld = (call) => (call === 1 ? 100 : 5);

const fixture = buildFixture(mupdf);
const scanned = buildScanned(mupdf);

test("analyzeFile reads each page's text and OCR and tells a scan from a page of text", async () => {
  const renders = [];
  const steps = [];
  const text = await analyzeFile(
    services(ocrSays(), renders),
    fixture,
    terms,
    dictionary,
    (done, total) => steps.push([done, total])
  );
  assert.equal(text.pages.length, 4);
  assert.deepEqual(renders, [OCR_DPI, OCR_DPI, OCR_DPI, OCR_DPI]);
  assert.deepEqual(steps, [
    [0, 4],
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ]);
  assert.ok(text.pages.every((page) => !page.scanned && page.ownText));
  assert.ok(text.pages[0].textBoxes.length > 0);
  assert.ok(text.pages[0].matches.some((m) => m.kind === "email"));
  const scan = await analyzeFile(
    services(ocrSays([SCANNED_LINE])),
    scanned,
    terms,
    dictionary
  );
  assert.ok(scan.pages.every((page) => page.scanned));
  assert.deepEqual(
    scan.pages.map((page) => page.ownText),
    [false, false],
    "a hidden layer is no text of its own"
  );
  assert.deepEqual(
    scan.pages[1].lines[0].map((w) => [w.text, w.redact]),
    [
      ["Scanned", false],
      ["by", false],
      [STUDENT.first, true],
    ]
  );
  const [x0, y0] = scan.pages[1].lines[0][0].box;
  assert.ok(Math.abs(x0 - 72) < 0.01 && Math.abs(y0 - 72) < 0.01, "page space");
  assert.equal(scan.pages[1].ocrBoxes.length, 1);
});

test("analyzeFile counts the text it reads as a page's own, when the page's hidden-text read throws, only when it holds a letter or digit", async () => {
  const run = services();
  const texts = ["\uFFFD\uFFFD \u200B", "3"];
  const { read } = run.mu;
  run.mu.read = async (key, index) => ({
    ...(await read(key, index)),
    text: texts[index],
  });
  run.mu.hidden = later(() => {
    throw new Error("unreadable");
  });
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages.map((page) => page.ownText),
    [false, true]
  );
});

test("analyzeFile counts as a page's own only text that shows, so a kept scan whose text is all hidden reads as OCR's", async () => {
  const kept = (analysis) =>
    analysis.pages.map(() => ({ drawn: [], rebuild: false }));
  const scan = await analyzeFile(services(), scanned, terms, dictionary);
  assert.deepEqual(
    scan.pages.map((page) => page.ownText),
    [false, false]
  );
  assert.equal(textSource(scan, kept(scan)), "ocr");
  const text = await analyzeFile(services(), fixture, terms, dictionary);
  assert.equal(textSource(text, kept(text)), "pdf");
  const run = services();
  const { hidden } = run.mu;
  run.mu.hidden = later((sourceKey, key, index) => {
    if (index === 0) {
      throw new Error("unreadable");
    }
    return hidden(sourceKey, key, index);
  });
  const unread = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    unread.pages.map((page) => page.ownText),
    [true, false],
    "the text read decides for a page whose hidden-text read threw"
  );
  assert.equal(textSource(unread, kept(unread)), "mixed");
});

test("analyzeFile reads `ocr.lanes` pages at once, with the same result in page order", async () => {
  const one = await analyzeFile(services(), fixture, terms, dictionary);
  const ocr = heldOcr(3, { hold: firstHeld });
  const started = [];
  const three = await analyzeFile(
    services(ocr),
    fixture,
    terms,
    dictionary,
    (index, total) => started.push([index, total])
  );
  assert.equal(ocr.most, 3);
  const plain = (analysis) =>
    analysis.pages.map((page) => [page.matches, page.scanned]);
  assert.deepEqual(plain(three), plain(one));
  const count = one.pages.length;
  assert.deepEqual(started, [
    ...Array.from({ length: count }, (_, i) => [i, count]),
    [count, count],
  ]);
});

test("analyzeFile rejects with a page's OCR error once the pages under way end, and closes the file", async () => {
  const ocr = heldOcr(2, { fail: 1 });
  const run = services(ocr);
  const { close } = run.mu;
  let underWay = -1;
  run.mu.close = (key) => {
    underWay = ocr.now;
    return close(key);
  };
  await assert.rejects(
    analyzeFile(run, fixture, terms, dictionary),
    /OCR failed/u
  );
  assert.equal(underWay, 0);
  assert.equal(ocr.calls, 2, "no page starts after the failure");
});

test("analyzeFile rejects a file the engine cannot open", async () => {
  await assert.rejects(
    analyzeFile(
      services(),
      new TextEncoder().encode("not a pdf"),
      terms,
      dictionary
    ),
    (error) => typeof error.code === "string"
  );
});

/** An analyzed page, made by hand: one OCR line of `Ada wrote` and a name. */
const handPage = (scannedPage) => ({
  bounds: [0, 0, 612, 792],
  hidden: [],
  lines: [
    [
      { box: [72, 72, 100, 86], redact: false, text: "Ada" },
      { box: [104, 72, 140, 86], redact: true, text: STUDENT.first },
    ],
  ],
  hiddenProbes: [],
  matches: [],
  ocrBoxes: [[103, 71, 141, 87]],
  rebuildByDefault: scannedPage,
  scanned: scannedPage,
  sidewaysBoxes: [],
  textBoxes: [[10, 10, 20, 20]],
});

test("planFile rebuilds scans by default and keeps other pages' layout", () => {
  const analysis = { pages: [handPage(true), handPage(false)] };
  const [scan, text] = planFile(analysis);
  assert.deepEqual(
    scan.rebuild[0].map((w) => w.redact),
    [false, true]
  );
  assert.deepEqual(text, {
    boxes: [
      [10, 10, 20, 20],
      [103, 71, 141, 87],
    ],
    hidden: [],
    whole: [],
  });
});

test("planFile follows the reviewer's choice and drawn boxes", () => {
  const analysis = { pages: [handPage(true), handPage(false)] };
  const drawn = [[70, 70, 90, 80]];
  const [scan, text] = planFile(analysis, [
    { drawn },
    { drawn, rebuild: true },
  ]);
  assert.deepEqual(
    scan.rebuild[0].map((w) => w.redact),
    [true, true]
  );
  assert.ok(text.rebuild, "a page of text rebuilt on request");
  const [kept] = planFile(analysis, [{ drawn, rebuild: false }]);
  assert.deepEqual(kept, {
    boxes: [
      [10, 10, 20, 20],
      [103, 71, 141, 87],
    ],
    hidden: [],
    whole: drawn,
  });
  assert.equal(analysis.pages[0].lines[0][0].redact, false, "not changed");
});

test("a rebuilt page leaves out what the text layer matched and OCR misread", () => {
  // The text layer matched under "Ada", as when OCR misreads a name.
  const page = { ...handPage(true), textBoxes: [[71, 71, 101, 87]] };
  const [scan] = planFile({ pages: [page] });
  assert.deepEqual(
    scan.rebuild[0].map((w) => w.redact),
    [true, true]
  );
  assert.deepEqual(foundBoxes(page, true), [
    [72, 72, 100, 86],
    [104, 72, 140, 86],
  ]);
  assert.deepEqual(foundBoxes(page, false), [
    [71, 71, 101, 87],
    [103, 71, 141, 87],
  ]);
});

test("a rebuilt page keeps the word above a name, which the name's box reaches", () => {
  // A text-layer box runs from ascender to descender, into the line above.
  const page = {
    ...handPage(true),
    lines: [
      [{ box: [72, 52, 110, 68], redact: false, text: "Display" }],
      [{ box: [72, 72, 118, 86], redact: false, text: STUDENT.first }],
    ],
    textBoxes: [[72, 66, 118, 89]],
  };
  const [scan] = planFile({ pages: [page] });
  assert.deepEqual(
    scan.rebuild.map((words) => words.map((w) => w.redact)),
    [[false], [true]]
  );
});

test("a sideways name goes whole: each piece OCR split on a rebuilt page, all its text on a kept one", () => {
  // A sideways name: its box is tall, and OCR read it as stacked pieces.
  const page = {
    ...handPage(true),
    lines: [
      [{ box: [72, 100, 86, 118], redact: false, text: "Ot" }],
      [{ box: [72, 150, 86, 166], redact: false, text: "ine" }],
    ],
    sidewaysBoxes: [[70, 98, 88, 168]],
    textBoxes: [],
  };
  const [scan, kept] = planFile({
    pages: [page, { ...page, rebuildByDefault: false, scanned: false }],
  });
  assert.deepEqual(
    scan.rebuild.map((words) => words.map((w) => w.redact)),
    [[true], [true]]
  );
  assert.deepEqual(kept, {
    boxes: [[103, 71, 141, 87]],
    hidden: [],
    whole: [[70, 98, 88, 168]],
  });
  assert.deepEqual(foundBoxes(page, false), [
    [103, 71, 141, 87],
    [70, 98, 88, 168],
  ]);
});

test("finishFile redacts a PDF of text clean in one round, a sideways name included", async () => {
  const run = services();
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.deepEqual(
    {
      hits: result.hits,
      moved: result.moved,
      problems: result.problems,
      rounds: result.rounds,
    },
    { hits: [], moved: [], problems: [], rounds: 1 }
  );
  const text = allText(result.bytes);
  for (const secret of SECRETS) {
    assert.ok(!text.includes(secret), `${secret} in the text`);
  }
  for (const kept of KEPT) {
    assert.ok(text.includes(kept), `${kept} kept`);
  }
});

test("finishFile rebuilds a scan as text with the name gone", async () => {
  const run = services(ocrSays([SCANNED_LINE]));
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.deepEqual(result.hits, []);
  assert.deepEqual(result.problems, []);
  const doc = openPdf(mupdf, result.bytes);
  for (let i = 0; i < doc.countPages(); i += 1) {
    const page = readPage(mupdf, doc, i);
    assert.ok(page.text.includes("Scanned by"), `page ${i} keeps its words`);
    assert.ok(!page.text.includes(STUDENT.first), `page ${i} keeps the name`);
    assert.equal(page.imageCover, 0, `page ${i} keeps its image`);
  }
});

test("finishFile opens only the redaction it reads back when it keeps no page", async () => {
  const run = services(ocrSays([SCANNED_LINE]));
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  const { open } = run.mu;
  let opened = 0;
  run.mu.open = (key, bytes) => {
    opened += 1;
    return open(key, bytes);
  };
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.ok(result.bytes, "the rebuilt scan passes");
  assert.equal(opened, 1, "no file opened to read hidden text back");
});

test("finishFile takes a name only the second OCR reading finds, and writes the first reading's words", async () => {
  // The first reading garbles the name; the second reads it in the same place.
  const garbled = [word("Scanned", 300), word("by", 600), word("Xqzzrv", 700)];
  const run = services(ocrSays([garbled], [[word(STUDENT.first, 700)]]));
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages[1].lines[0].map((w) => [w.text, w.redact]),
    [
      ["Scanned", false],
      ["by", false],
      ["Xqzzrv", true],
    ]
  );
  assert.equal(analysis.pages[1].ocrBoxes.length, 1);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  const { text } = readPage(mupdf, openPdf(mupdf, result.bytes), 1);
  assert.ok(text.includes("Scanned by"), "the first reading's words");
  assert.ok(!text.includes("Xqzzrv"), "the word under the second's match");
  assert.ok(!text.includes(STUDENT.first), "the name");
});

test("finishFile keeps the line under a name only the second OCR reading finds", async () => {
  // Set solid, the next line starts within a padded box of the name's line.
  const first = [
    [word("Scanned", 300), word("by", 600), word("Xqzzrv", 700)],
    [word("gauge", 700, 362)],
  ];
  const run = services(ocrSays(first, [[word(STUDENT.first, 700)]]));
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages[1].lines.flat().map((w) => [w.text, w.redact]),
    [
      ["Scanned", false],
      ["by", false],
      ["Xqzzrv", true],
      ["gauge", false],
    ]
  );
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  const { text } = readPage(mupdf, openPdf(mupdf, result.bytes), 1);
  assert.ok(text.includes("gauge"), "the line below");
  assert.ok(!text.includes("Xqzzrv"), "the word under the second's match");
});

test("analyzeFile marks every piece under a vertical name only the second OCR reading finds", async () => {
  const at = (text, y0) => ({
    bbox: { x0: 700, x1: 760, y0, y1: y0 + 60 },
    text,
  });
  const upright = { bbox: { x0: 700, x1: 760, y0: 300, y1: 780 } };
  const run = services(
    ocrSays(
      [[at("Xq", 300)], [at("zz", 510)], [at("rv", 720)]],
      [[{ ...upright, text: STUDENT.first }]]
    )
  );
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages[1].lines.flat().map((w) => [w.text, w.redact]),
    [
      ["Xq", true],
      ["zz", true],
      ["rv", true],
    ]
  );
});

test("analyzeFile marks both pieces of a name stacked two high that only the second OCR reading finds, its box under twice as tall as wide", async () => {
  const piece = (text, y0, y1) => ({
    bbox: { x0: 700, x1: 760, y0, y1 },
    text,
  });
  const stack = { bbox: { x0: 700, x1: 760, y0: 300, y1: 410 } };
  const run = services(
    ocrSays(
      [[piece("Xq", 300, 360)], [piece("rv", 380, 410)]],
      [[{ ...stack, text: STUDENT.first }]]
    )
  );
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages[1].lines.flat().map((w) => [w.text, w.redact]),
    [
      ["Xq", true],
      ["rv", true],
    ]
  );
});

test("analyzeFile keeps the line above a short name only the second OCR reading finds, its box a little taller than wide", async () => {
  const at = (text, y0, x1 = 760) => ({
    bbox: { x0: 700, x1, y0, y1: y0 + 60 },
    text,
  });
  const run = services(
    ocrSays(
      [[at("gauge", 238)], [at("Xq", 300, 750)]],
      [[at(STUDENT.first, 300, 750)]]
    )
  );
  const analysis = await analyzeFile(run, scanned, terms, dictionary);
  assert.deepEqual(
    analysis.pages[1].lines.flat().map((w) => [w.text, w.redact]),
    [
      ["gauge", false],
      ["Xq", true],
    ]
  );
});

test("planFile removes a kept page's text wholly under a tall OCR box, and along the band under a level one", () => {
  const tall = [300, 100, 312, 160];
  const page = { ...handPage(false), ocrBoxes: [[103, 71, 141, 87], tall] };
  const [kept] = planFile({ pages: [page] });
  assert.deepEqual(kept.boxes, [
    [10, 10, 20, 20],
    [103, 71, 141, 87],
  ]);
  assert.deepEqual(kept.whole, [tall]);
});

test("planFile keeps a rebuilt page's small line in the space a large text match's box holds above its letters", () => {
  const page = {
    ...handPage(true),
    lines: [[{ box: [200, 100, 260, 108], redact: false, text: "Presented" }]],
    textBoxes: [[180, 96, 300, 150]],
  };
  const [rebuilt] = planFile({ pages: [page] });
  assert.deepEqual(
    rebuilt.rebuild[0].map((w) => w.redact),
    [false]
  );
});

test("finishFile redacts again what reading the result back finds", async () => {
  const ocr = ocrSays();
  const run = services(ocr);
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const plan = planFile(analysis);
  plan[0] = { boxes: [[0, 0, 1, 1]] };
  const before = ocr.calls;
  const result = await finishFile(run, analysis, plan, terms, dictionary);
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.moved, [], "the second round's boxes are areas too");
  assert.ok(!allText(result.bytes).includes(STUDENT.first));
  const boxed = plan.filter(
    ({ boxes, whole = [] }) => boxes.length + whole.length > 0
  ).length;
  assert.equal(ocr.calls - before, 2 * boxed, "pages with boxes, each round");
});

test("finishFile counts the pages each round has read back, then the check, and in lanes gives the same file and counts a page once it is read", async () => {
  const run = services();
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const plan = planFile(analysis);
  plan[0] = { boxes: [[0, 0, 1, 1]] };
  const steps = [];
  const result = await finishFile(run, analysis, plan, terms, dictionary, (s) =>
    steps.push(s)
  );
  const pages = analysis.pages.length;
  const round = (r) =>
    Array.from({ length: pages + 1 }, (_, done) => ({ done, pages, round: r }));
  assert.deepEqual(steps, [...round(1), ...round(2), { checking: true }]);
  // In lanes, the first page's reading ends last. Every page here reads by
  // OCR, so no step counts more pages read than readings ended.
  const held = heldOcr(3, { hold: firstHeld });
  const laneSteps = [];
  const again = await finishFile(
    services(held),
    analysis,
    plan,
    terms,
    dictionary,
    (s) => laneSteps.push({ ...s, ended: held.ended.size })
  );
  assert.deepEqual(again.bytes, result.bytes);
  const first = laneSteps.filter((s) => s.round === 1);
  assert.deepEqual(
    first.map((s) => s.done),
    round(1).map((s) => s.done)
  );
  for (const step of first) {
    assert.ok(
      step.done <= step.ended,
      `${step.done} counted, ${step.ended} read`
    );
  }
});

test("finishFile removes whole a name its band left pieces of, in a second round", async () => {
  const run = services();
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  // The rotated page's sideways name, planned as if it ran level.
  const plan = planFile(analysis).map(({ boxes, whole }) => ({
    boxes: [...boxes, ...whole],
  }));
  const result = await finishFile(run, analysis, plan, terms, dictionary);
  assert.equal(result.rounds, 2);
  const rotated = readPage(mupdf, openPdf(mupdf, result.bytes), 1).text;
  assert.equal(rotated.trim(), "Rotated page for");
});

test("finishFile blocks a file in which a name is still found after the last round", async () => {
  const run = services(ocrSays([[word(STUDENT.first, 300)]]));
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.equal(result.bytes, null);
  assert.equal(result.rounds, MAX_ROUNDS);
  assert.deepEqual(result.leftovers, [1, 2, 3, 4]);
});

test("finishFile gives no bytes for a file the check does not pass", async () => {
  const hit = { kind: "name", page: 1, where: "text", word: "ottoline" };
  const run = {
    ...services(),
    check: () => Promise.resolve({ hits: [hit], problems: [] }),
  };
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.equal(result.bytes, null);
  assert.deepEqual(result.hits, [hit]);
});

test("finishFile blocks a kept page drawing a name the redaction cannot reach, and passes it rebuilt", async () => {
  const run = services();
  const unreachable = buildUnreachable(mupdf);
  const analysis = await analyzeFile(run, unreachable, terms, dictionary);
  const kept = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.deepEqual(
    { ...kept, rounds: undefined },
    {
      bytes: null,
      hiddenLeft: [],
      hits: [],
      leftovers: [],
      moved: [],
      problems: [],
      rounds: undefined,
      unreachable: [1, 2],
    }
  );
  const rebuild = [
    { drawn: [], rebuild: true },
    { drawn: [], rebuild: true },
  ];
  const rebuilt = await finishFile(
    run,
    analysis,
    planFile(analysis, rebuild),
    terms,
    dictionary
  );
  assert.deepEqual(rebuilt.unreachable, []);
  assert.ok(rebuilt.bytes, "the rebuilt pages pass");
  const others = buildTerms(
    [{ ids: [], logins: [], names: ["Wexford, Bramble"] }],
    ""
  );
  const unmatched = await analyzeFile(run, unreachable, others, dictionary);
  const clean = await finishFile(
    run,
    unmatched,
    planFile(unmatched),
    others,
    dictionary
  );
  assert.deepEqual(clean.unreachable, []);
  assert.ok(clean.bytes, "a page with nothing to remove stays as it is");
});

/**
 * A result blocked by `hiddenLeft`, `hits`, `leftovers`, `moved`,
 * `unreachable`, and `problems`.
 */
const blocked = ({
  hiddenLeft = [],
  hits = [],
  leftovers = [],
  moved = [],
  problems = [],
  unreachable = [],
}) => ({
  bytes: null,
  hiddenLeft,
  hits,
  leftovers,
  moved,
  problems,
  unreachable,
});

test("pagesToRebuild names the pages a blocked file's reasons name, when the review keeps each", () => {
  const analysis = {
    pages: [
      { rebuildByDefault: false, scanned: false },
      { rebuildByDefault: false, scanned: false },
      { rebuildByDefault: true, scanned: true },
    ],
  };
  const review = initialReview(analysis);
  const hit = (page) => ({
    kind: "raw",
    page,
    where: "file",
    word: "ottoline",
  });
  assert.deepEqual(
    pagesToRebuild(
      analysis,
      review,
      blocked({ hits: [hit(2)], leftovers: [1, 2] })
    ),
    [1, 2]
  );
  assert.deepEqual(
    pagesToRebuild(
      analysis,
      review,
      blocked({ problems: [{ page: 2, problem: "annotations" }] })
    ),
    [2]
  );
  assert.deepEqual(
    pagesToRebuild(analysis, review, blocked({ hiddenLeft: [2, 1] })),
    [1, 2]
  );
  assert.deepEqual(
    pagesToRebuild(analysis, review, blocked({ hiddenLeft: [1], moved: [1] })),
    [1]
  );
  const second = review.map((page, i) =>
    i === 1 ? { ...page, rebuild: true } : page
  );
  for (const [result, choices] of [
    [{ ...blocked({}), bytes: new Uint8Array(1) }, review],
    [
      blocked({ hits: [hit(1)], problems: [{ page: 0, problem: "metadata" }] }),
      review,
    ],
    [blocked({ hits: [hit(0)] }), review],
    [blocked({ leftovers: [3] }), review],
    [blocked({ unreachable: [1, 2] }), second],
  ]) {
    assert.deepEqual(
      pagesToRebuild(analysis, choices, result),
      [],
      JSON.stringify(result)
    );
  }
});

test("finishReviewed rebuilds as text the kept pages a run leaves blocked, and passes the file", async () => {
  const run = services();
  const unreachable = buildUnreachable(mupdf);
  const analysis = await analyzeFile(run, unreachable, terms, dictionary);
  const steps = [];
  const result = await finishReviewed(
    run,
    analysis,
    initialReview(analysis),
    terms,
    dictionary,
    (step) => steps.push(step)
  );
  assert.ok(result.bytes, "the rebuilt pages pass");
  assert.deepEqual(result.rebuilt, [1, 2]);
  assert.deepEqual(
    result.review.map((page) => page.rebuild),
    [true, true]
  );
  assert.ok(steps.some((step) => step.rebuilt?.join() === "1,2"));
  assert.ok(steps.some((step) => !step.rebuilt));
  const text = allText(result.bytes);
  for (const secret of SECRETS) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("finishReviewed leaves a clean file and its review as they were", async () => {
  const run = services();
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const review = initialReview(analysis);
  const result = await finishReviewed(run, analysis, review, terms, dictionary);
  assert.ok(result.bytes);
  assert.deepEqual(result.rebuilt, []);
  assert.equal(result.review, review);
});

test("finishReviewed rebuilds once, and blocks a file its rebuilt pages still fail", async () => {
  const hit = { kind: "name", page: 1, where: "text", word: "ottoline" };
  let checks = 0;
  const run = {
    ...services(),
    check: () => {
      checks += 1;
      return Promise.resolve({ hits: [hit], problems: [] });
    },
  };
  const analysis = await analyzeFile(run, fixture, terms, dictionary);
  const result = await finishReviewed(
    run,
    analysis,
    initialReview(analysis),
    terms,
    dictionary
  );
  assert.equal(checks, 2);
  assert.equal(result.bytes, null);
  assert.deepEqual(result.hits, [hit]);
  assert.deepEqual(result.rebuilt, [1]);
  assert.deepEqual(
    result.review.map((page) => page.rebuild),
    [true, false, false, false]
  );
});

const hiddenFile = buildHidden(mupdf);

const helvetica = new mupdf.Font("Helvetica");

/** The width of `words` in 12 pt Helvetica. */
const widthOf = (words) =>
  [...words].reduce(
    (sum, c) =>
      sum +
      helvetica.advanceGlyph(helvetica.encodeCharacter(c.codePointAt(0)), 0),
    0
  ) * 12;

/**
 * The line OCR reads where `words` are set in 12 pt Helvetica from (`x`,
 * `y`) on a 792 pt page, each word close around its letters, in pixels at
 * OCR_DPI.
 */
function seenLine(x, y, words) {
  const px = OCR_DPI / 72;
  let at = x;
  return words.split(" ").map((text) => {
    const bbox = {
      x0: at * px,
      x1: (at + widthOf(text)) * px,
      y0: (792 - y - 9) * px,
      y1: (792 - y + 2) * px,
    };
    at += widthOf(`${text} `);
    return { bbox, text };
  });
}

/** OCR that reads `pages[n]` on the nth page it is shown, and nothing on the rest. */
function ocrByPage(pages) {
  const ocr = {
    calls: 0,
    readings: later(() => {
      ocr.calls += 1;
      return structuredClone([pages[ocr.calls - 1] ?? [], []]);
    }),
  };
  return ocr;
}

test("a rebuilt form keeps the label between two answers in a layer that is off", async () => {
  const analysis = await analyzeFile(
    services(
      ocrByPage([
        [
          [
            ...seenLine(72, 700, "Name:"),
            ...seenLine(120, 700, STUDENT.first),
            ...seenLine(300, 700, "Date:"),
            ...seenLine(350, 700, "Monday"),
          ],
        ],
      ])
    ),
    buildFormAnswers(mupdf),
    terms,
    dictionary
  );
  const [rebuilt] = planFile(analysis, [{ drawn: [], rebuild: true }]);
  assert.deepEqual(
    rebuilt.rebuild.flat().map((w) => w.text),
    ["Name:", "Date:"]
  );
  assert.deepEqual(
    analysis.pages[0].hidden.map((line) => line.text),
    [STUDENT.first, "Monday"]
  );
});

/**
 * What a kept page of `buildNeedAppearances(mupdf, need)` reads as, and
 * whether its answer ships.
 */
async function formAnswerKept(need) {
  const run = services();
  const analysis = await analyzeFile(
    run,
    buildNeedAppearances(mupdf, need),
    terms,
    dictionary
  );
  const review = initialReview(analysis);
  const result = await finishReviewed(run, analysis, review, terms, dictionary);
  return {
    hidden: analysis.pages[0].hidden,
    hiddenText: hiddenTextOf(analysis, result.review),
    rebuild: review[0].rebuild,
    rebuilt: result.rebuilt,
    shipped:
      result.bytes !== null && allText(result.bytes).includes(TYPED_ANSWER),
  };
}

const KEPT_ANSWER = {
  hidden: [],
  hiddenText: "",
  rebuild: false,
  rebuilt: [],
  shipped: true,
};

test("a kept page keeps a form answer that NeedAppearances has MuPDF lay out anew as the file opens", async () => {
  assert.deepEqual(await formAnswerKept(true), KEPT_ANSWER);
});

test("a kept page keeps a form answer MuPDF draws as stored when NeedAppearances is false", async () => {
  assert.deepEqual(await formAnswerKept(false), KEPT_ANSWER);
});

/**
 * A kept page of `bytes` run end to end: its matches' kinds, whether it was
 * rebuilt, and the output's text with its spaces and line breaks taken
 * out, or null when the check blocked the file.
 */
async function keptRun(bytes) {
  const run = services();
  const analysis = await analyzeFile(run, bytes, terms, dictionary);
  const review = initialReview(analysis);
  const result = await finishReviewed(run, analysis, review, terms, dictionary);
  return {
    kinds: analysis.pages.flatMap((page) => page.matches.map((m) => m.kind)),
    rebuilt: result.rebuilt,
    text: result.bytes && allText(result.bytes).replace(/\s/gu, ""),
  };
}

test("a kept page loses a roster ID in a comb field that NeedAppearances has MuPDF lay out a cell at a time, and the check passes", async () => {
  const kept = await keptRun(
    buildComb(mupdf, { chars: STUDENT.id, need: true, perCell: false })
  );
  assert.deepEqual(kept.kinds, ["id"]);
  assert.deepEqual(kept.rebuilt, []);
  assert.equal(kept.text, "Student:");
});

test("a kept page loses a roster ID in a comb field whose stored appearance draws a cell at a time", async () => {
  const kept = await keptRun(
    buildComb(mupdf, { chars: STUDENT.id, need: false, perCell: true })
  );
  assert.deepEqual(kept.kinds, ["id"]);
  assert.equal(kept.text, "Student:");
});

test("a kept page loses a name typed into a comb field", async () => {
  const kept = await keptRun(
    buildComb(mupdf, { chars: STUDENT.first, need: true, perCell: false })
  );
  assert.deepEqual(kept.kinds, ["name"]);
  assert.equal(kept.text, "Student:");
});

test("a kept page loses an ID or a phone number typed with spaces into a comb field, its space's cell left empty, laid out anew or stored a cell at a time", async () => {
  const values = [
    ["918 273 6450", "phone"],
    ["934 000 123", "id"],
    ["541 737 1234", "phone"],
  ];
  const runs = values.flatMap(([chars]) =>
    [
      { need: true, perCell: false },
      { need: false, perCell: true },
    ].map((how) => keptRun(buildComb(mupdf, { chars, ...how })))
  );
  const kept = await Promise.all(runs);
  assert.deepEqual(
    kept.map(({ kinds, text }) => [kinds, text]),
    values.flatMap(([, kind]) => [
      [[kind], "Student:"],
      [[kind], "Student:"],
    ])
  );
});

/** A one-page PDF turned `rotate` degrees, with Helvetica as F1, drawing `content`. */
function turnedPdf(rotate, content) {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 612, 792], rotate, { Font: { F1: font } }, content)
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

test("a kept page keeps a row of turned digits in both readers, and loses a comb upright on a turned page", async () => {
  const digits = [..."4172635"];
  const shows = (place) =>
    `BT /F1 10 Tf ${digits.map((d, i) => `${place(i)} Tm (${d}) Tj`).join(" ")} ET`;
  const sideways = [24, 32].flatMap((pitch) => [
    // Drawn for an unturned page, then shown turned a quarter.
    turnedPdf(
      90,
      shows((i) => `1 0 0 1 300 ${200 + pitch * i}`)
    ),
    // Each glyph turned on an unturned page, a quarter and three quarters.
    turnedPdf(
      0,
      shows((i) => `0 1 -1 0 ${100 + pitch * i} 300`)
    ),
    turnedPdf(
      0,
      shows((i) => `0 -1 1 0 ${100 + pitch * i} 300`)
    ),
    // Each glyph mirrored, its baseline right to left, as a mirrored line
    // runs.
    turnedPdf(
      0,
      shows((i) => `-1 0 0 1 ${400 - pitch * i} 300`)
    ),
  ]);
  const numbers = [..."123456789"]
    .map((d, i) => `1 0 0 1 40 ${200 + 24 * i} Tm (${d}) Tj`)
    .join(" ");
  const prose = "A line of ordinary prose beside the numbers.";
  const lined = turnedPdf(
    90,
    `BT /F1 10 Tf ${numbers} 1 0 0 1 72 200 Tm (${prose}) Tj ET`
  );
  const comb = turnedPdf(
    90,
    `BT /F1 12 Tf ${[...STUDENT.id].map((d, i) => `0 1 -1 0 300 ${100 + 20 * i} Tm (${d}) Tj`).join(" ")} ET`
  );
  const [lines, upright, ...turned] = await Promise.all(
    [lined, comb, ...sideways].map(keptRun)
  );
  for (const page of turned) {
    assert.deepEqual([page.kinds, page.rebuilt], [[], []]);
    assert.equal(page.text, digits.join(""));
  }
  assert.deepEqual([lines.kinds, lines.rebuilt], [[], []]);
  assert.equal(lines.text, `123456789${prose.replace(/\s/gu, "")}`);
  assert.deepEqual(
    [upright.kinds, upright.rebuilt, upright.text],
    [["id"], [], ""]
  );
});

test("a kept page loses digits upright on the page in a Type3 font whose FontMatrix flips y, however the flip is met and at any font size", async () => {
  const pages = [
    { design: "cm", size: 12 },
    { design: "Tm", size: 12 },
    { design: "cm", size: 1 },
    { design: "Tm", size: 1 },
    { design: "down", size: 1 },
  ].map((how) => buildType3Digits(mupdf, { chars: STUDENT.id, ...how }));
  const kept = await Promise.all(pages.map(keptRun));
  assert.deepEqual(
    kept.map(({ kinds, rebuilt, text }) => [kinds, rebuilt, text]),
    pages.map(() => [["id"], [], ""])
  );
});

test("a kept page keeps every single-character word of ordinary text, a list of seven digits included", async () => {
  const lines = [
    "I saw a b c and I left",
    "Steps 1 2 3",
    "Rate each from 1 2 3 4 5 6 7",
  ];
  const kept = await keptRun(
    pdfOf(
      lines
        .map((line, i) => `BT /F1 12 Tf 72 ${700 - 20 * i} Td (${line}) Tj ET`)
        .join("\n")
    )
  );
  assert.deepEqual(kept.kinds, []);
  assert.equal(kept.text, lines.join("").replace(/\s/gu, ""));
});

test("a rebuilt page leaves out a word at least half inside an undrawn hidden line, and keeps one less than half inside or under hidden text of another reason", () => {
  // "Ada" (72 to 100) has 5 of its 28 pt inside the line; the name, all 36.
  const undrawn = { box: [95, 70, 160, 88], reason: "layer", text: "Draft" };
  const [layer, white] = planFile({
    pages: [
      { ...handPage(true), hidden: [undrawn] },
      { ...handPage(true), hidden: [{ ...undrawn, reason: "color" }] },
    ],
  });
  assert.deepEqual(
    layer.rebuild.flat().map((w) => w.text),
    ["Ada"]
  );
  assert.deepEqual(
    white.rebuild.flat().map((w) => w.text),
    ["Ada", STUDENT.first]
  );
});

test("planFile leaves out of a rebuilt page the words OCR read where the file as it opens draws nothing", async () => {
  // buildFixture page 3 draws "Corner" outside its crop, and page 4 draws "Layer" in a layer that is off.
  const analysis = await analyzeFile(
    services(
      ocrByPage([
        [],
        [],
        [
          seenLine(150, 600, "Kept inside the crop"),
          seenLine(20, 20, `Corner ${STUDENT.last}`),
        ],
        [
          seenLine(72, 700, "Visible layer text"),
          seenLine(72, 650, `Layer ${STUDENT.last}`),
        ],
      ])
    ),
    fixture,
    terms,
    dictionary
  );
  const plan = planFile(analysis, [
    {},
    {},
    { drawn: [], rebuild: true },
    { drawn: [], rebuild: true },
  ]);
  const written = (page) => page.rebuild.flat().map((w) => w.text);
  assert.deepEqual(written(plan[2]), ["Kept", "inside", "the", "crop"]);
  assert.deepEqual(written(plan[3]), ["Visible", "layer", "text"]);
  assert.deepEqual(
    foundBoxes(analysis.pages[2], true),
    [],
    "no black box where nothing showed"
  );
});

test("analyzeFile gives each page its hidden text and rebuilds by default a page whose letters lie or whose hidden text cannot be taken alone", async () => {
  const analysis = await analyzeFile(services(), hiddenFile, terms, dictionary);
  assert.deepEqual(
    analysis.pages.map((page) => page.rebuildByDefault),
    [false, true, true, false]
  );
  const first = analysis.pages[0].hidden.map(({ reason, text }) => ({
    reason,
    text,
  }));
  assert.ok(
    first.some(
      (line) => line.text === "White Ottoline" && line.reason === "color"
    )
  );
  assert.deepEqual(
    initialReview(analysis).map((page) => page.rebuild),
    [false, true, true, false]
  );
  assert.deepEqual(
    planFile(analysis)[0].hidden,
    analysis.pages[0].hiddenProbes
  );
});

test("planFile keeps a page whose letters lie when the review unticks it", async () => {
  const analysis = await analyzeFile(services(), hiddenFile, terms, dictionary);
  const plan = planFile(analysis, [{}, {}, { drawn: [], rebuild: false }, {}]);
  assert.equal(plan[2].rebuild, undefined);
  assert.ok(Array.isArray(plan[2].hidden));
});

test("analyzeFile rebuilds by default a page whose hidden-text read throws and goes on to the next", async () => {
  const mu = inProcess();
  mu.hidden = later((_source, _key, index) => {
    if (index === 0) {
      throw new Error("unreadable");
    }
    return { hidden: [], lies: 0, probes: [], stuck: 0 };
  });
  const analysis = await analyzeFile(
    { check, mu, ocr: ocrSays() },
    hiddenFile,
    terms,
    dictionary
  );
  const [first, second] = analysis.pages;
  assert.deepEqual(
    [first.hidden, first.hiddenProbes, first.lies, first.stuck],
    [[], [], 0, 1]
  );
  assert.equal(first.rebuildByDefault, true);
  assert.equal(second.rebuildByDefault, false);
});

test("moved names each page whose render differs outside every box it leaves out", async () => {
  const line = "BT /F1 12 Tf 72 700 Td (Visible line) Tj ET\n";
  // A 4 pt square at (300, 300), which page space, from the top, puts at y 488.
  const square = "0 g 300 300 4 4 re f\n";
  const before = pdfOf(line, line);
  const after = pdfOf(line + square, line + square);
  const around = [299, 487, 305, 493];
  assert.deepEqual(
    await inProcess().moved(before, after, [
      { exclude: [around], index: 0 },
      { exclude: [[72, 80, 200, 100]], index: 1 },
    ]),
    [2]
  );
  assert.deepEqual(
    await inProcess().moved(before, before, [
      { exclude: [], index: 0 },
      { exclude: [], index: 1 },
    ]),
    []
  );
});

test("finishFile removes text left wholly under a black box, and the file passes", async () => {
  const run = services();
  const analysis = await analyzeFile(run, hiddenFile, terms, dictionary);
  assert.deepEqual(
    analysis.pages[3].hiddenProbes,
    [],
    "the note shows until the name's box covers it"
  );
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, initialReview(analysis)),
    terms,
    dictionary
  );
  assert.ok(result.bytes, "the file passes");
  const { text } = readPage(mupdf, openPdf(mupdf, result.bytes), 3);
  assert.ok(text.includes("Report by"), "the visible words");
  assert.ok(!text.includes("note"), "the note under the name's box");
  assert.ok(!text.includes(STUDENT.last), "the name");
  assert.deepEqual(result.hiddenLeft, []);
  assert.deepEqual(result.moved, []);
});

test("finishFile blocks a kept page whose cleanup pass leaves hidden text", async () => {
  // Every read-back of a page gives what the first gave, as though the
  // probes added for the note under the name's box took nothing.
  const run = services();
  const analysis = await analyzeFile(run, hiddenFile, terms, dictionary);
  const { hidden } = run.mu;
  const first = new Map();
  const reads = [];
  run.mu.hidden = async (sourceKey, key, index) => {
    reads.push(index);
    if (!first.has(index)) {
      first.set(index, await hidden(sourceKey, key, index));
    }
    return first.get(index);
  };
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, initialReview(analysis)),
    terms,
    dictionary
  );
  assert.ok(first.get(3).probes.length > 0, "the note has probes");
  assert.deepEqual(reads, [0, 3, 3], "page 4 read again after the cleanup");
  assert.deepEqual(result.hiddenLeft, [4]);
  assert.equal(result.bytes, null);
});

/**
 * A page drawing "Shown" from (72, 700), "Hidden" from the same origin in
 * a layer that is off when the file opens, and a visible line below.
 */
function layerOnShown() {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const ocg = doc.addObject({ Name: "(Draft)", Type: "OCG" });
  const line = (y, words) => `BT /F1 12 Tf 72 ${y} Td (${words}) Tj ET\n`;
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv }, Properties: { OC1: ocg } },
      `${line(700, "Shown")}/OC /OC1 BDC ${line(700, "Hidden")}EMC\n${line(600, "Another visible line")}`
    )
  );
  doc
    .getTrailer()
    .get("Root")
    .put("OCProperties", { D: { OFF: [ocg] }, OCGs: [ocg] });
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

test("finishFile blocks a kept page whose hidden text has no clean probe, which the read-back cannot see, and finishReviewed rebuilds it", async () => {
  // The read-back reads the normalized output, every layer on, so the
  // "Hidden" its analysis found in a layer that is off reads as shown there.
  const run = services();
  const analysis = await analyzeFile(run, layerOnShown(), terms, dictionary);
  const [page] = analysis.pages;
  assert.deepEqual(
    page.hidden.map(({ reason, text }) => [text, reason]),
    [["Hidde", "layer"]]
  );
  assert.ok(page.stuck > 0, 'no probe misses the letters of "Shown"');
  const review = [{ drawn: [], rebuild: false }];
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, review),
    terms,
    dictionary
  );
  assert.deepEqual(result.hiddenLeft, [1]);
  assert.equal(result.bytes, null);
  const reviewed = await finishReviewed(
    run,
    analysis,
    review,
    terms,
    dictionary
  );
  assert.deepEqual(reviewed.rebuilt, [1]);
  assert.ok(reviewed.bytes, "the rebuilt page passes");
  assert.ok(!allText(reviewed.bytes).includes("Hidden"));
  assert.equal(hiddenTextOf(analysis, reviewed.review), "");
});

/** Page 1 of `bytes` drawn in gray at 72 dpi: its samples and their frame. */
function grayPage(bytes) {
  const doc = openPdf(mupdf, bytes);
  const page = doc.loadPage(0);
  mupdf.emptyStore();
  const pixmap = page.toPixmap(
    mupdf.Matrix.identity,
    mupdf.ColorSpace.DeviceGray,
    false,
    true
  );
  const drawn = {
    height: pixmap.getHeight(),
    pixels: pixmap.getPixels().slice(),
    stride: pixmap.getStride(),
    width: pixmap.getWidth(),
    x: pixmap.getX(),
    y: pixmap.getY(),
  };
  pixmap.destroy();
  page.destroy();
  doc.destroy();
  return drawn;
}

/** Whether some pixel of `box` (page space) is darker in `after` than in `before` by 16 or more. */
function darkerIn(before, after, [x0, y0, x1, y1]) {
  for (
    let y = Math.max(0, Math.floor(y0) - before.y);
    y < Math.min(before.height, Math.ceil(y1) - before.y);
    y += 1
  ) {
    for (
      let x = Math.max(0, Math.floor(x0) - before.x);
      x < Math.min(before.width, Math.ceil(x1) - before.x);
      x += 1
    ) {
      const at = y * before.stride + x;
      if (before.pixels[at] - after.pixels[at] >= 16) {
        return true;
      }
    }
  }
  return false;
}

test("finishFile takes hidden text out in place, with no black box where it was", async () => {
  const run = services();
  const analysis = await analyzeFile(
    run,
    pdfOf(
      [
        "BT /F1 12 Tf 72 700 Td (Visible line) Tj ET",
        "1 1 1 rg BT /F1 12 Tf 72 650 Td (Planted white words) Tj ET 0 g",
        "BT /F1 12 Tf 3 Tr 72 600 Td (Planted invisible words) Tj ET\n",
      ].join("\n")
    ),
    terms,
    dictionary
  );
  const [page] = analysis.pages;
  assert.deepEqual(
    page.hidden.map(({ reason, text }) => [text, reason]),
    [
      ["Planted white words", "color"],
      ["Planted invisible words", "invisible"],
    ]
  );
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis),
    terms,
    dictionary
  );
  assert.ok(result.bytes, "the file passes");
  assert.ok(!allText(result.bytes).includes("Planted"), "the hidden text");
  const before = grayPage(analysis.normalized);
  const after = grayPage(result.bytes);
  for (const { box, text } of page.hidden) {
    assert.ok(!darkerIn(before, after, box), `a box over "${text}"`);
  }
});

/**
 * `run`, which shows "Shown Hidden Shown" from (72, 700), with an image
 * drawn after it over "Hidden", from x 112.02 to 150.04.
 */
const coveredMiddle = (run) =>
  pdfOf(`BT /F1 12 Tf 72 700 Td ${run} ET\nq 40 0 0 16 111 696 cm /Im1 Do Q\n`);

test("finishFile blocks a page whose hidden removal moved visible letters, and finishReviewed rebuilds it", async () => {
  // MuPDF 1.28.6, removing glyphs partway into a TJ string, drops the
  // first one's width, so the rest of the run moves left by it: here the
  // "H", 8.664 pt. A Tj moves when more letters of a word follow what it
  // loses; losing the whole word "Hidden", it moves nothing.
  const run = services();
  const tj = await analyzeFile(
    run,
    coveredMiddle("(Shown Hidden Shown) Tj"),
    terms,
    dictionary
  );
  const clean = await finishFile(run, tj, planFile(tj), terms, dictionary);
  assert.deepEqual(clean.hiddenLeft, []);
  assert.ok(!allText(clean.bytes).includes("Hidden"), "the covered word");
  const analysis = await analyzeFile(
    run,
    coveredMiddle("[(Shown Hidden Shown)] TJ"),
    terms,
    dictionary
  );
  assert.deepEqual(
    analysis.pages[0].hidden.map(({ reason, text }) => [text, reason]),
    [["Hidden", "covered"]]
  );
  const review = initialReview(analysis);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, review),
    terms,
    dictionary
  );
  assert.deepEqual(result.moved, [1]);
  assert.deepEqual(result.hiddenLeft, []);
  assert.equal(result.bytes, null);
  const reviewed = await finishReviewed(
    run,
    analysis,
    review,
    terms,
    dictionary
  );
  assert.deepEqual(reviewed.rebuilt, [1]);
  assert.ok(reviewed.bytes, "the rebuilt page passes");
});

test("finishFile blocks, and finishes, a page whose read-back throws", async () => {
  const run = services();
  const analysis = await analyzeFile(run, hiddenFile, terms, dictionary);
  const plan = planFile(analysis, initialReview(analysis));
  const { hidden, moved } = run.mu;
  run.mu.hidden = later((sourceKey, key, index) => {
    if (index === 3) {
      throw new Error("unreadable");
    }
    return hidden(sourceKey, key, index);
  });
  const unread = await finishFile(run, analysis, plan, terms, dictionary);
  assert.deepEqual(unread.hiddenLeft, [4]);
  assert.equal(unread.bytes, null);
  run.mu.hidden = hidden;
  run.mu.moved = later(() => {
    throw new Error("unreadable");
  });
  const unmoved = await finishFile(run, analysis, plan, terms, dictionary);
  assert.deepEqual(unmoved.moved, [1, 4], "every page it was asked about");
  assert.deepEqual(unmoved.hiddenLeft, []);
  assert.equal(unmoved.bytes, null);
  run.mu.moved = moved;
  run.mu.shifted = later(() => {
    throw new Error("unreadable");
  });
  const unshifted = await finishFile(run, analysis, plan, terms, dictionary);
  assert.deepEqual(unshifted.moved, [1, 4], "every page the plan keeps");
  assert.deepEqual(unshifted.hiddenLeft, []);
  assert.equal(unshifted.bytes, null);
});

/** A page drawing `show` in 12 pt Helvetica from (72, 700). */
const shown = (show) => pdfOf(`BT /F1 12 Tf 72 700 Td ${show} ET\n`);

test("finishFile blocks a page whose letters moved, and finishReviewed rebuilds it", async () => {
  // The name's boxes take each word from the middle of the string: in a TJ
  // the rest of the line moves left by each word's first letter, in a Tj
  // not. The TJ sets "today" 36 pt off, so it moves 18.672 pt and stays
  // clear of the boxes; nearer, it would slide under one and read as
  // covered text left on the page too.
  const line = `Report by ${STUDENT.first} ${STUDENT.last}`;
  const run = services();
  const analysis = await analyzeFile(
    run,
    shown(`[(${line}) -3000 (today)] TJ`),
    terms,
    dictionary
  );
  const review = initialReview(analysis);
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, review),
    terms,
    dictionary
  );
  assert.deepEqual(result.moved, [1]);
  assert.deepEqual(result.hiddenLeft, []);
  assert.equal(result.bytes, null);
  const reviewed = await finishReviewed(
    run,
    analysis,
    review,
    terms,
    dictionary
  );
  assert.deepEqual(reviewed.rebuilt, [1]);
  assert.ok(reviewed.bytes, "the rebuilt page passes");
  const text = allText(reviewed.bytes);
  for (const secret of SECRETS) {
    assert.ok(!text.includes(secret), secret);
  }
  const tj = await analyzeFile(
    run,
    shown(`(${line} today) Tj`),
    terms,
    dictionary
  );
  const kept = await finishFile(run, tj, planFile(tj), terms, dictionary);
  assert.deepEqual(kept.moved, []);
  assert.ok(kept.bytes, "the page drawn as a Tj passes kept");
});

/** A file listing one page object twice, drawing `show` as `shown` does. */
function listedTwice(show) {
  const doc = new mupdf.PDFDocument();
  const page = doc.addPage(
    [0, 0, 612, 792],
    0,
    { Font: { F1: doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin") } },
    `BT /F1 12 Tf 72 700 Td ${show} ET\n`
  );
  doc.insertPage(-1, page);
  doc.insertPage(-1, page);
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

test("finishFile blocks a kept page with nothing to remove whose letters a removal on another page took", async () => {
  // Both pages are one page object, so the box drawn over "Quill" on page 1
  // takes it from page 2 too, outside every area of page 2.
  const run = services();
  const analysis = await analyzeFile(
    run,
    listedTwice("(Shown Quill Shown) Tj"),
    terms,
    dictionary
  );
  const result = await finishFile(
    run,
    analysis,
    planFile(analysis, [
      { drawn: [[111.5, 82, 135.8, 95]], rebuild: false },
      { drawn: [], rebuild: false },
    ]),
    terms,
    dictionary
  );
  assert.deepEqual(result.moved, [2]);
  assert.equal(result.bytes, null);
});
