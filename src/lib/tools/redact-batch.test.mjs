import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import {
  blockReasons,
  initialReview,
  mappingCsv,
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
      matches: [{ word: "ottoline" }, { word: "ottoline" }],
      rebuildByDefault: false,
      scanned: false,
    },
    {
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
    rebuilt: 2,
  });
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
        original: "Sprint 2, Lantern.pdf",
        redacted: `${ID}.pdf`,
        source: "pdf",
      },
      { original: "scan.pdf", redacted: `${ID}-ocr.pdf`, source: "ocr" },
    ]),
    `original_filename,redacted_filename,text\r\n"Sprint 2, Lantern.pdf",${ID}.pdf,pdf\r\nscan.pdf,${ID}-ocr.pdf,ocr\r\n`
  );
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
