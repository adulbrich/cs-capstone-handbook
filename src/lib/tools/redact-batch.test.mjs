import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { finishText, reviewText } from "../../data/redact-pdfs.mjs";
import {
  blockReasons,
  hiddenTextOf,
  initialReview,
  mappingCsv,
  readingOrder,
  redactedName,
  reviewCounts,
  takeFiles,
  textSource,
  zipFiles,
} from "./redact-batch.mjs";

const named = (...names) => names.map((name) => ({ name }));

test("takeFiles takes new PDFs and skips other files and repeated names", () => {
  const { added, skipped } = takeFiles(
    named("a.pdf"),
    named("b.PDF", "notes.txt", "a.pdf", "c.pdf", "c.pdf")
  );
  assert.deepEqual(
    added.map((f) => f.name),
    ["b.PDF", "c.pdf"]
  );
  assert.deepEqual(skipped, ["notes.txt", "a.pdf", "c.pdf"]);
});

const analysis = {
  pages: [
    {
      hidden: [],
      matches: [{ word: "ottoline" }, { word: "ottoline" }],
      rebuildByDefault: false,
      scanned: false,
    },
    {
      hidden: [],
      matches: [{ word: "ottoline" }, { word: "934000123" }],
      rebuildByDefault: true,
      scanned: true,
    },
  ],
};

test("initialReview rebuilds the scans and draws nothing", () => {
  assert.deepEqual(initialReview(analysis), [
    { drawn: [], rebuild: false },
    { drawn: [], rebuild: true },
  ]);
});

test("reviewCounts counts each page's words once, rebuilt pages, and drawn boxes", () => {
  const review = [
    { drawn: [[0, 0, 1, 1]], rebuild: true },
    { drawn: [], rebuild: true },
  ];
  assert.deepEqual(reviewCounts(analysis, review), {
    drawn: 1,
    found: 3,
    hidden: 0,
    rebuilt: 2,
  });
});

/** A hidden line, as `hiddenText` gives it. */
const line = (text, reason = "color") => ({ box: [0, 0, 1, 1], reason, text });

/** An analyzed file whose pages hold `hidden`, each a list of lines. */
const withHidden = (...hidden) => ({
  pages: hidden.map((lines) => ({ hidden: lines, matches: [] })),
});

/** A review keeping every page but the numbers `rebuilt`. */
const keeping = (pages, ...rebuilt) =>
  Array.from({ length: pages }, (_, index) => ({
    drawn: [],
    rebuild: rebuilt.includes(index + 1),
  }));

test("reviewCounts counts the hidden lines on kept pages", () => {
  const file = withHidden(
    [line("a"), line("b")],
    [line("c")],
    [line("d"), line("e"), line("f")]
  );
  assert.equal(reviewCounts(file, keeping(3, 2)).hidden, 5);
});

test("hiddenTextOf lists the hidden text of the pages a review keeps", () => {
  const file = withHidden(
    [line("Transparent Ottoline", "transparent"), line("White Ottoline")],
    [line("Rebuilt Ottoline")],
    [line("Corner", "outside")],
    []
  );
  assert.equal(
    hiddenTextOf(file, keeping(4, 2)),
    "1: Transparent Ottoline / White Ottoline; 3: Corner"
  );
  assert.equal(hiddenTextOf(withHidden([], []), keeping(2)), "");
});

test("readingOrder lists a page's hidden lines top to bottom by baseline, then left to right", () => {
  /** A line `size` pt tall from `x0`, its top at `top`: its baseline 0.2 em above its bottom. */
  const at = (text, x0, top, size = 10) => ({
    box: [x0, top, x0 + 20, top + size],
    reason: "color",
    text,
  });
  // Drawn: the lowest line first, then a large line right of a small one, both on the baseline at 116.
  const drawn = [
    at("Last", 72, 300),
    at("Right", 300, 100, 20),
    at("Left", 72, 108),
  ];
  assert.deepEqual(
    readingOrder(drawn).map((l) => l.text),
    ["Left", "Right", "Last"]
  );
  assert.equal(
    hiddenTextOf(withHidden(drawn), keeping(1)),
    "1: Left / Right / Last"
  );
});

test("reviewText.notes says why a page is rebuilt by default, both reasons when both hold", () => {
  const lies =
    "This page's letters show other text than a program reads from them, so the tool rebuilds the page as text by default.";
  const stuck =
    "Hidden text on this page sits on letters a reader sees, or the tool couldn't check the page for it, so the tool rebuilds the page as text by default.";
  assert.deepEqual(reviewText.notes({ lies: 0, stuck: 0 }), []);
  assert.deepEqual(reviewText.notes({ lies: 2, stuck: 0 }), [lies]);
  // Hidden text on visible letters, and a read that threw (no lines, stuck 1).
  assert.deepEqual(
    reviewText.notes({ hidden: [line("a")], lies: 0, stuck: 1 }),
    [stuck]
  );
  assert.deepEqual(reviewText.notes({ hidden: [], lies: 0, stuck: 1 }), [
    stuck,
  ]);
  assert.deepEqual(reviewText.notes({ lies: 1, stuck: 3 }), [lies, stuck]);
});

test("reviewText.why names every reason hiddenText gives", () => {
  assert.deepEqual(Object.keys(reviewText.why).sort(), [
    "clipped",
    "color",
    "covered",
    "invisible",
    "layer",
    "outside",
    "tiny",
    "transparent",
  ]);
});

test("blockReasons lists the check's hits, the leftover and unreachable pages, and the problems", () => {
  const reasons = blockReasons({
    hiddenLeft: [],
    hits: [{ kind: "name", page: 2, where: "text", word: "ottoline" }],
    leftovers: [3],
    moved: [],
    problems: [
      { page: 0, problem: "outline" },
      { page: 3, problem: "annotations" },
    ],
    unreachable: [4],
  });
  assert.deepEqual(reasons, [
    { page: 2, reason: "hit", where: "text", word: "ottoline" },
    { page: 3, reason: "leftover" },
    { page: 4, reason: "unreachable" },
    { page: 0, problem: "outline", reason: "problem" },
    { page: 3, problem: "annotations", reason: "problem" },
  ]);
  assert.deepEqual(
    blockReasons({
      hiddenLeft: [],
      hits: [],
      leftovers: [],
      moved: [],
      problems: [],
      unreachable: [],
    }),
    []
  );
});

/** A finished file's result with nothing wrong but `fields`. */
const blocked = (fields) => ({
  hiddenLeft: [],
  hits: [],
  leftovers: [],
  moved: [],
  problems: [],
  unreachable: [],
  ...fields,
});

test("blockReasons names a page whose letters moved once, as moved, when hidden text is left on it too", () => {
  assert.deepEqual(blockReasons(blocked({ hiddenLeft: [2, 4], moved: [4] })), [
    { page: 2, reason: "hidden" },
    { page: 4, reason: "moved" },
  ]);
});

test("blockReasons leaves out the check's hidden text on a page it names for hidden text left, so the page gets one line", () => {
  const hiddenText = (page) => ({ page, problem: "hidden text" });
  assert.deepEqual(
    blockReasons(
      blocked({
        hiddenLeft: [2, 4],
        moved: [4],
        problems: [
          hiddenText(2),
          hiddenText(3),
          hiddenText(4),
          { page: 2, problem: "annotations" },
        ],
      })
    ),
    [
      { page: 2, reason: "hidden" },
      { page: 4, reason: "moved" },
      { page: 3, problem: "hidden text", reason: "problem" },
      { page: 2, problem: "annotations", reason: "problem" },
    ]
  );
});

test("the blocked note words a page with hidden text left and a page whose letters moved", () => {
  const note = (fields) =>
    blockReasons(blocked(fields)).map((item) => finishText.reason(item, 3));
  assert.deepEqual(note({ hiddenLeft: [2] }), [
    "Page 2: text no reader sees was still there after the redaction. Rebuild the page as text.",
  ]);
  assert.deepEqual(note({ moved: [3] }), [
    "Page 3: the redaction moved letters a reader sees, or removed some it wasn't meant to. Rebuild the page as text.",
  ]);
});

test("blockReasons names each page hidden text was left on", () => {
  assert.deepEqual(
    blockReasons({
      hiddenLeft: [2],
      hits: [],
      leftovers: [],
      moved: [],
      problems: [],
      unreachable: [],
    }),
    [{ page: 2, reason: "hidden" }]
  );
});

test("blockReasons names each page whose letters moved", () => {
  assert.deepEqual(
    blockReasons({
      hiddenLeft: [],
      hits: [],
      leftovers: [],
      moved: [3],
      problems: [],
      unreachable: [],
    }),
    [{ page: 3, reason: "moved" }]
  );
});

const ID = "3f1c2a9e-0b4d-4e8f-9a7b-6c5d4e3f2a1b";

test("textSource says whether only OCR read all, none, or some of a file's pages, a page with no text kept among them", () => {
  const read = (...pages) => [
    { pages: pages.map(([ownText]) => ({ ownText })) },
    pages.map(([, rebuild]) => ({ drawn: [], rebuild })),
  ];
  assert.equal(textSource(...read([false, true], [true, true])), "ocr");
  assert.equal(textSource(...read([false, false])), "ocr");
  assert.equal(textSource(...read([true, false], [true, false])), "pdf");
  assert.equal(textSource(...read([false, true], [true, false])), "mixed");
});

test("redactedName names a file by a random UUID, marked when only OCR read it", () => {
  assert.equal(
    redactedName(() => ID, "pdf"),
    `${ID}.pdf`
  );
  assert.equal(
    redactedName(() => ID, "mixed"),
    `${ID}.pdf`
  );
  assert.equal(
    redactedName(() => ID, "ocr"),
    `${ID}-ocr.pdf`
  );
});

test("mappingCsv pairs each original name with its redacted name and how it was read", () => {
  assert.equal(
    mappingCsv([
      {
        hidden: "",
        original: "Sprint 2, Lantern.pdf",
        redacted: `${ID}.pdf`,
        source: "pdf",
      },
      {
        hidden: "",
        original: "scan.pdf",
        redacted: `${ID}-ocr.pdf`,
        source: "ocr",
      },
    ]),
    `original_filename,redacted_filename,text,hidden_text\r\n"Sprint 2, Lantern.pdf",${ID}.pdf,pdf,\r\nscan.pdf,${ID}-ocr.pdf,ocr,\r\n`
  );
});

test("mappingCsv adds each file's hidden text", () => {
  const rows = mappingCsv([
    {
      hidden: "1: Transparent Ottoline / White Ottoline; 3: Corner",
      original: "a.pdf",
      redacted: `${ID}.pdf`,
      source: "pdf",
    },
    { hidden: "", original: "b.pdf", redacted: `${ID}-ocr.pdf`, source: "ocr" },
  ]).split("\r\n");
  assert.ok(rows[0].endsWith(",hidden_text"));
  assert.equal(
    rows[1],
    `a.pdf,${ID}.pdf,pdf,1: Transparent Ottoline / White Ottoline; 3: Corner`
  );
  assert.equal(rows[2], `b.pdf,${ID}-ocr.pdf,ocr,`);
});

test("zipFiles stores each file under its redacted name, undated", () => {
  const bytes = new Uint8Array([37, 80, 68, 70]);
  const zip = zipFiles([{ bytes, original: "x.pdf", redacted: `${ID}.pdf` }]);
  assert.deepEqual(Object.keys(unzipSync(zip)), [`${ID}.pdf`]);
  assert.deepEqual([...unzipSync(zip)[`${ID}.pdf`]], [...bytes]);
  assert.ok(!new TextDecoder().decode(zip).includes("x.pdf"));
});

test("zipFiles orders entries by redacted name, not as the files were added", () => {
  const bytes = new Uint8Array([37]);
  const zip = zipFiles([
    { bytes, original: "Avery.pdf", redacted: "f0.pdf" },
    { bytes, original: "Blake.pdf", redacted: "0a.pdf" },
    { bytes, original: "Casey.pdf", redacted: "9c.pdf" },
  ]);
  assert.deepEqual(Object.keys(unzipSync(zip)), ["0a.pdf", "9c.pdf", "f0.pdf"]);
});
