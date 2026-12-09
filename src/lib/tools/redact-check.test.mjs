import assert from "node:assert/strict";
import { test } from "node:test";
import { zlibSync } from "fflate";
import * as mupdf from "mupdf";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { textBoxes } from "./redact-boxes.mjs";
import {
  checkPdf,
  imageViews,
  pagesHolding,
  rawHits,
  scanRaw,
} from "./redact-check.mjs";
import { findMatches } from "./redact-match.mjs";
import {
  buildComb,
  buildFixture,
  buildPhoto,
  buildThumbnail,
  buildType3Digits,
  STUDENT,
} from "./redact-pdf.fixture.mjs";
import { normalizePdf, openPdf, readPage, redactPdf } from "./redact-pdf.mjs";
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
const documentOptions = {
  standardFontDataUrl: new URL(
    "../../../node_modules/pdfjs-dist/standard_fonts/",
    import.meta.url
  ).pathname,
};
const noText = () => Promise.resolve("");

const normalized = normalizePdf(mupdf, buildFixture(mupdf));
const doc = openPdf(mupdf, normalized);
const boxes = Array.from({ length: doc.countPages() }, (_, i) => {
  const page = readPage(mupdf, doc, i);
  // The pipeline takes a kept page's hidden text out first, as the check expects.
  const { probes } = hiddenText(
    mupdf,
    { bytes: normalized, doc, source: doc },
    i
  );
  return {
    boxes: textBoxes(page, findMatches(page.text, terms, dictionary)),
    hidden: probes,
  };
});
const redacted = redactPdf(mupdf, normalized, boxes);

/** How many image objects `scan` lists for each size. */
const imageCounts = (scan) =>
  [...scan.images].map(([size, nums]) => [size, nums.length]);

/** A one-object PDF holding a stream with `dict` entries and `data`. */
function streamPdf(dict, data) {
  const head = new TextEncoder().encode(
    `%PDF-1.7\n1 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`
  );
  const tail = new TextEncoder().encode("\nendstream\nendobj\n%%EOF\n");
  return new Uint8Array([...head, ...data, ...tail]);
}

test("checkPdf reads a comb field's cells, one a character, as one word, an ID's and a name's alike", async () => {
  const textHits = async (chars) => {
    const { hits } = await checkPdf({
      bytes: normalizePdf(
        mupdf,
        buildComb(mupdf, { chars, need: false, perCell: true })
      ),
      dictionary,
      documentOptions,
      ocrImage: noText,
      pdfjs,
      terms,
    });
    return hits
      .filter(({ where }) => where === "text")
      .map(({ kind, word }) => [kind, word]);
  };
  assert.deepEqual(await textHits(STUDENT.id), [["id", STUDENT.id]]);
  assert.deepEqual(await textHits(STUDENT.first), [
    ["name", STUDENT.first.toLowerCase()],
  ]);
});

test("checkPdf reads a comb field's cells across an empty cell, where a value typed with spaces leaves one, as the value reads as plain text", async () => {
  const values = [
    ["918 273 6450", "phone"],
    ["934 000 123", "id"],
    ["541 737 1234", "phone"],
  ];
  const checks = values.flatMap(([chars]) =>
    [
      { need: true, perCell: false },
      { need: false, perCell: true },
    ].map((how) =>
      checkPdf({
        bytes: normalizePdf(mupdf, buildComb(mupdf, { chars, ...how })),
        dictionary,
        documentOptions,
        ocrImage: noText,
        pdfjs,
        terms,
      })
    )
  );
  const found = (await Promise.all(checks)).map(({ hits }) =>
    hits
      .filter(({ where }) => where === "text")
      .map(({ kind, word }) => [kind, word])
  );
  assert.deepEqual(
    found,
    values.flatMap(([chars, kind]) => [[[kind, chars]], [[kind, chars]]])
  );
});

test("checkPdf reads cells as the page shows them, turned by its rotation: a comb upright on a turned page joins, a column of line numbers does not", async () => {
  // Shown turned a quarter clockwise, text upright on screen runs up the
  // page's own space, and a column on screen is a row there.
  const turned = (cells) => {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    const shows = cells.map(
      ([x, y, char]) => `0 1 -1 0 ${x} ${y} Tm (${char}) Tj`
    );
    pdf.insertPage(
      -1,
      pdf.addPage(
        [0, 0, 612, 792],
        90,
        { Font: { F1: font } },
        `BT /F1 12 Tf ${shows.join(" ")} ET`
      )
    );
    return pdf.saveToBuffer("").asUint8Array().slice();
  };
  const textHits = async (bytes) => {
    const { hits } = await checkPdf({
      bytes,
      dictionary,
      documentOptions,
      ocrImage: noText,
      pdfjs,
      terms,
    });
    return hits
      .filter(({ where }) => where === "text")
      .map(({ kind, word }) => [kind, word]);
  };
  const comb = [...STUDENT.id].map((char, i) => [300, 100 + 20 * i, char]);
  assert.deepEqual(await textHits(turned(comb)), [["id", STUDENT.id]]);
  const numbers = [..."123456789"].map((char, i) => [100 + 14 * i, 72, char]);
  assert.deepEqual(await textHits(turned(numbers)), []);
});

test("checkPdf reads digits upright on the page in a Type3 font whose FontMatrix flips y as one word, however the flip is met and at any font size", async () => {
  const checks = await Promise.all(
    [
      { design: "cm", size: 12 },
      { design: "Tm", size: 12 },
      { design: "cm", size: 1 },
      { design: "Tm", size: 1 },
      { design: "down", size: 1 },
    ].map((how) =>
      checkPdf({
        bytes: buildType3Digits(mupdf, { chars: STUDENT.id, ...how }),
        dictionary,
        documentOptions,
        ocrImage: noText,
        pdfjs,
        terms,
      })
    )
  );
  assert.deepEqual(
    checks.map(({ hits }) =>
      hits
        .filter(({ where }) => where === "text")
        .map(({ kind, word }) => [kind, word])
    ),
    new Array(5).fill([["id", STUDENT.id]])
  );
});

test("checkPdf joins no glyphs turned on the page as it shows them: digits drawn for an unturned page on a turned one, or turned on an unturned one", async () => {
  const digits = [..."4172635"];
  const page = (rotate, place) => {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
    const shows = digits.map((d, i) => `${place(i)} Tm (${d}) Tj`).join(" ");
    pdf.insertPage(
      -1,
      pdf.addPage(
        [0, 0, 612, 792],
        rotate,
        { Font: { F1: font } },
        `BT /F1 10 Tf ${shows} ET`
      )
    );
    return pdf.saveToBuffer("").asUint8Array().slice();
  };
  const pages = [24, 32].flatMap((pitch) => [
    page(90, (i) => `1 0 0 1 300 ${200 + pitch * i}`),
    page(0, (i) => `0 1 -1 0 ${100 + pitch * i} 300`),
    page(0, (i) => `0 -1 1 0 ${100 + pitch * i} 300`),
    page(0, (i) => `-1 0 0 1 ${400 - pitch * i} 300`),
  ]);
  const checks = await Promise.all(
    pages.map((bytes) =>
      checkPdf({
        bytes,
        dictionary,
        documentOptions,
        ocrImage: noText,
        pdfjs,
        terms,
      })
    )
  );
  assert.deepEqual(
    checks.map(({ hits }) => hits),
    new Array(8).fill([])
  );
});

test("scanRaw decodes Flate streams and counts the images a page could paint", () => {
  const scan = scanRaw(redacted);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(imageCounts(scan), [["100x50", 1]]);
  assert.deepEqual(rawHits(scan, terms), []);
  const source = scanRaw(normalized);
  assert.deepEqual(imageCounts(source), [["100x50", 2]]);
  const found = rawHits(source, terms);
  for (const word of ["ottoline", "quillfeather", STUDENT.id, STUDENT.login]) {
    assert.ok(found.includes(word), word);
  }
});

test("scanRaw names a stream it cannot decode", () => {
  const lzw = streamPdf("/Filter /LZWDecode", new Uint8Array([1, 2, 3]));
  assert.deepEqual(scanRaw(lzw).problems, [
    { num: "1", problem: "stream 1: LZWDecode" },
  ]);
  const broken = streamPdf("/Filter /FlateDecode", new Uint8Array([1, 2, 3]));
  assert.deepEqual(scanRaw(broken).problems, [
    { num: "1", problem: "stream 1: FlateDecode" },
  ]);
  const good = streamPdf(
    "/Filter /FlateDecode",
    zlibSync(new TextEncoder().encode(`(${STUDENT.first}) Tj`))
  );
  assert.deepEqual(rawHits(scanRaw(good), terms), ["ottoline"]);
});

test("scanRaw searches a JPEG's bytes, where its EXIF lives", () => {
  const jpeg = streamPdf(
    "/Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode",
    new TextEncoder().encode(`\xff\xd8 Exif Artist ${STUDENT.last} \xff\xd9`)
  );
  assert.deepEqual(rawHits(scanRaw(jpeg), terms), ["quillfeather"]);
});

/** The bytes of `text`, one a character. */
const bytesOf = (text) => [...new TextEncoder().encode(text)];
/** A JPEG marker segment: `marker`, its length, and `payload`. */
const segment = (marker, payload) => [
  0xff,
  marker,
  Math.floor((payload.length + 2) / 256),
  (payload.length + 2) % 256,
  ...payload,
];
/** A JPEG of `segments`, then a start of scan and its compressed `data`. */
const jpegOf = (segments, data) =>
  streamPdf(
    "/Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode",
    new Uint8Array([
      0xff,
      0xd8,
      ...segments.flat(),
      ...segment(0xda, [1, 1, 0, 0, 63, 0]),
      ...data,
      0xff,
      0xd9,
    ])
  );

test("scanRaw searches a JPEG's segments, not its compressed image, whose bytes spell words by chance", () => {
  const chance = bytesOf(`${STUDENT.first} aae@su.on`);
  const photo = scanRaw(jpegOf([], chance));
  assert.deepEqual(rawHits(photo, terms), []);
  assert.deepEqual(photo.problems, []);
  const exif = scanRaw(
    jpegOf([segment(0xe1, bytesOf(`Exif\0\0Artist ${STUDENT.last}`))], chance)
  );
  assert.deepEqual(rawHits(exif, terms), ["quillfeather"]);
  assert.deepEqual(exif.problems, [
    { num: "1", problem: "image 1: JPEG metadata" },
  ]);
  const fax = (dict) =>
    rawHits(
      scanRaw(streamPdf(`${dict} /Filter /CCITTFaxDecode`, chance)),
      terms
    );
  assert.deepEqual(fax("/Subtype /Image /Width 8 /Height 1"), []);
  assert.deepEqual(fax(""), ["aae@su.on", "ottoline"]);
});

/** The raw scan of a one-stream file whose stream holds `content`. */
const contentScan = (content) =>
  scanRaw(streamPdf("", new TextEncoder().encode(content)));
/** The raw hits of a one-stream file whose stream holds `content`. */
const contentHits = (content, words = terms) =>
  rawHits(contentScan(content), words);

test("scanRaw reads the text a stream shows as a reader sees it, a piece of a longer word only as that word", () => {
  const mark = buildTerms([], "Mark");
  assert.deepEqual(contentHits("BT [(The bench)-15(mark)] TJ ET", mark), []);
  assert.deepEqual(contentHits("BT (The bench) Tj (mark) Tj ET", mark), []);
  assert.deepEqual(contentHits("BT [(The)-300(mark)] TJ ET", mark), ["mark"]);
  assert.deepEqual(contentHits("BT [(Ottoline)-15(s)] TJ ET"), []);
  for (const content of [
    "BT [(Otto)-15(line)] TJ ET",
    "BT [(Ottoline)-300(wrote)] TJ ET",
    "BT (Ottoline) Tj 10 0 Td (s) Tj ET",
    "BT (Ottoline) Tj /F2 9 Tf (s) Tj ET",
    "BT (Ottoline) Tj 1 0 0 rg (s) Tj ET",
    "BT (Ottoline) Tj ET BT (s) Tj ET",
    "BT (x) Tj T* (Ottoline) ' ET",
    "/Span << /ActualText (Ottoline) >> BDC BT (s) Tj ET EMC",
    "/P (Ottoline) gs BT (s) Tj ET",
    "[(Ottoline",
  ]) {
    assert.deepEqual(contentHits(content), ["ottoline"], content);
  }
});

test("scanRaw reads no inline image's data and no stray bracket as syntax, so the text after either is still found", () => {
  const image = (byte) =>
    `q BI /W 4 /H 1 /BPC 8 /CS /G ID \x01${byte}\x02 EI Q`;
  for (const byte of ["<", "(", "[", "%"]) {
    const shown = (text) => `${image(byte)}\nBT (${text}) Tj ET`;
    assert.deepEqual(
      contentHits(shown("Quillfeather")),
      ["quillfeather"],
      byte
    );
    assert.deepEqual(contentHits(shown(STUDENT.id)), [STUDENT.id], byte);
    assert.deepEqual(contentHits(shown("x@y.edu")), ["x@y.edu"], byte);
  }
  for (const content of [
    "BT [(Ottoline) Tj (s)] TJ ET",
    "BT < (Ottoline) Tj ET BT <4F> Tj ET",
    "BT <4F (Ottoline) Tj ET BT <4F> Tj ET",
  ]) {
    assert.deepEqual(contentHits(content), ["ottoline"], content);
  }
});

test("scanRaw ends an inline image at an EI after white space and before white space, a name, or an array, reads on, as a problem, past an ID with no end or an EI other readers cannot read past, and skips a '<' that opens no string", () => {
  const name = "<4F74746F6C696E65>";
  const read = (content) => {
    const scan = contentScan(content);
    return [rawHits(scan, terms), scan.problems.map((p) => p.problem)];
  };
  const fine = [["ottoline"], []];
  const unreadable = ["stream 1: unreadable syntax"];
  assert.deepEqual(read(`BI /W 2 /H 1 ID \x01xEI ${name} Tj`), [
    ["ottoline"],
    unreadable,
  ]);
  for (const content of [
    "BI /W 4 /H 1 ID aEI( EI Q BT [(Otto)-15(line)] TJ ET",
    "BI /W 5 /H 1 ID a EI( EI Q BT [(Otto)-15(line)] TJ ET",
  ]) {
    assert.deepEqual(read(content), fine, content);
  }
  for (const content of [
    "BI /W 2 /H 1 ID \x01\x02 EI/GS1 gs BT [(Otto)-15(line)] TJ ET",
    "BI /W 2 /H 1 ID \x01\x02 EI[3]0 d BT [(Otto)-15(line)] TJ ET",
  ]) {
    assert.deepEqual(read(content), [["ottoline"], unreadable], content);
  }
  assert.deepEqual(read(`ID ${name} Tj ET BT (Ott\\157line) Tj`), fine);
  assert.deepEqual(
    read(`BI /W 1 /H 1 ID \x01 EI %\x02 EI Q BT (${STUDENT.id}.5) Tj ET`),
    [[STUDENT.id], []]
  );
  assert.deepEqual(read(`% ${name} Tj`), fine);
  assert.deepEqual(read(`BI /W 2 /H 1 ID \x01\x02 ${name} Tj`), [
    ["ottoline"],
    unreadable,
  ]);
  assert.deepEqual(read(`\x02<\x8a\x91\x00 BT ${name} Tj ET`), fine);
});

test("scanRaw records what each object points to, its parent included", () => {
  const { objects } = scanRaw(
    objectsPdf(
      "<< /Type /Pages /Kids [2 0 R] >>",
      "<< /Type /Page /Parent 1 0 R /Resources 3 0 R /Contents [4 0 R 5 0 R] >>"
    )
  );
  assert.deepEqual(
    objects.map((entry) => [...entry.refs]),
    [["2"], ["1", "3", "4", "5"]]
  );
});

test("scanRaw counts a stream it did not read, but no name or string spelling endstream", () => {
  const spelled = scanRaw(
    objectsPdf(
      "<< /endstream true /T (endstream) /Length 9 >>\nstream\nendstream\nendstream"
    )
  );
  assert.deepEqual(spelled.problems, []);
  const unread = new TextEncoder().encode(
    "%PDF-1.7\n1 0 obj\n<< >>\nendobj\n<< /Length 3 >>\nstream\nabc\nendstream\n%%EOF\n"
  );
  assert.deepEqual(scanRaw(unread).problems, [
    { num: null, problem: "stream count" },
  ]);
});

test("scanRaw reads a name that spells a keyword as a name", () => {
  const { problems, strings } = scanRaw(
    objectsPdf(
      `<< /endobj true /T (${STUDENT.first}) >>`,
      `<< /stream 1 /T (${STUDENT.last}) >>`
    )
  );
  assert.deepEqual(problems, []);
  assert.ok(strings.includes(STUDENT.first));
  assert.ok(strings.includes(STUDENT.last));
});

test("pagesHolding gives each object the pages that reach it, through the page tree but never another page, and none to an object no page reaches", () => {
  const objects = [
    { num: "1", refs: new Set(["2", "3", "8"]) },
    { num: "2", refs: new Set(["1", "5"]) },
    { num: "3", refs: new Set(["1", "5", "6"]) },
    { num: "5", refs: new Set() },
    { num: "6", refs: new Set(["7", "2"]) },
    { num: "8", refs: new Set() },
    { num: "9", refs: new Set(["5"]) },
  ];
  const holding = pagesHolding(objects, ["2", "3"]);
  assert.deepEqual(Object.fromEntries(holding), {
    1: [1, 2],
    2: [1],
    3: [2],
    5: [1, 2],
    6: [2],
    7: [2],
    8: [1, 2],
  });
  assert.equal(holding.get("9"), undefined);
});

test("checkPdf puts a hit in the file's bytes on the page that holds it, and on page 0 when none does", async () => {
  const pdf = new mupdf.PDFDocument();
  const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const text = "BT /F1 12 Tf 72 700 Td (Sprint notes) Tj ET";
  pdf.insertPage(
    -1,
    pdf.addPage([0, 0, 612, 792], 0, { Font: { F1: font } }, text)
  );
  const image = pdf.addObject({
    Note: pdf.newString(STUDENT.first),
    Type: "XObject",
  });
  pdf.insertPage(
    -1,
    pdf.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: font }, Hidden: image },
      text
    )
  );
  pdf.getTrailer().get("Root").put("Note", pdf.newString(STUDENT.last));
  const { hits } = await checkPdf({
    bytes: pdf.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(
    hits
      .map(({ page, where, word }) => [page, where, word])
      .sort((x, y) => x[0] - y[0]),
    [
      [0, "file", "quillfeather"],
      [2, "file", "ottoline"],
    ]
  );
});

test("checkPdf puts a problem with an object on each page that holds it, and on page 0 when none does", async () => {
  const pdf = new mupdf.PDFDocument();
  const unread = () => pdf.addRawStream("x", { Filter: "LZWDecode" });
  for (const resources of [{}, { Hidden: unread() }]) {
    pdf.insertPage(-1, pdf.addPage([0, 0, 612, 792], 0, resources, ""));
  }
  pdf.getTrailer().get("Root").put("Hidden", unread());
  const { problems } = await checkPdf({
    bytes: pdf.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(
    problems
      .map(({ page, problem }) => [page, problem.replace(/\d+/u, "N")])
      .sort(),
    [
      [0, "stream N: LZWDecode"],
      [2, "stream N: LZWDecode"],
    ]
  );
});

test("rawHits does not count a roster ID inside a decimal number", () => {
  assert.deepEqual(
    rawHits({ texts: [`72.${STUDENT.id} Td ${STUDENT.id}.5 cm`] }, terms),
    []
  );
  assert.deepEqual(rawHits({ texts: [`(ID ${STUDENT.id}.) Tj`] }, terms), [
    STUDENT.id,
  ]);
});

test("rawHits ignores short words and finds any email", () => {
  const short = buildTerms([{ ids: [], logins: [], names: ["Lin An"] }], "");
  assert.deepEqual(rawHits({ texts: ["Lin An wrote lin"] }, short), []);
  assert.deepEqual(rawHits({ texts: ["mail x.y@example.org"] }, short), [
    "x.y@example.org",
  ]);
});

test("imageViews unpacks 1-bit and RGB pixels", () => {
  const [bits] = imageViews({
    data: new Uint8Array([0b1010_0000, 0b0100_0000]),
    height: 2,
    kind: 1,
    width: 3,
  });
  assert.deepEqual(
    [...bits.rgba].filter((_, i) => i % 4 === 0),
    [255, 0, 255, 0, 255, 0]
  );
  const [rgb] = imageViews({
    data: new Uint8Array([1, 2, 3]),
    height: 1,
    kind: 2,
    width: 1,
  });
  assert.deepEqual([...rgb.rgba], [1, 2, 3, 255]);
});

test("checkPdf passes a redacted file", async () => {
  const result = await checkPdf({
    bytes: redacted,
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(result, { hits: [], problems: [] });
});

test("checkPdf finds names in the text, the metadata, and the file", async () => {
  const { hits, problems } = await checkPdf({
    bytes: normalized,
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  const where = new Set(hits.map((h) => h.where));
  for (const place of ["text", "info Author", "info Title", "file"]) {
    assert.ok(where.has(place), place);
  }
  const onFile = problems.filter((p) => p.page === 0).map((p) => p.problem);
  for (const problem of ["outline", "attachments"]) {
    assert.ok(onFile.includes(problem), problem);
  }
  const unpainted = "an image no page paints (100x50)";
  assert.ok(problems.some((p) => p.page === 1 && p.problem === unpainted));
  assert.ok(!onFile.includes(unpainted));
});

test("checkPdf puts an EI other readers cannot read past, and an image after it, on the page", async () => {
  const built = new mupdf.PDFDocument();
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceRGB,
    [0, 0, 30, 20],
    false
  );
  pixmap.clear(200);
  const content = [
    "q 100 0 0 20 72 400 cm",
    "BI /W 4 /H 1 /BPC 8 /CS /G ID \x10\x50\x90\xd0 EI",
    "/GS1 gs 0 0 1 1 re f Q",
    "q 30 0 0 20 72 100 cm /Im1 Do Q",
  ].join("\n");
  const page = built.addObject({
    Contents: built.addStream(
      Uint8Array.from(content, (char) => char.charCodeAt(0)),
      {}
    ),
    MediaBox: [0, 0, 612, 792],
    Resources: {
      ExtGState: { GS1: built.addObject({ CA: 0.5, Type: "ExtGState" }) },
      XObject: { Im1: built.addImage(new mupdf.Image(pixmap)) },
    },
    Type: "Page",
  });
  built.insertPage(-1, page);
  const source = normalizePdf(mupdf, built.saveToBuffer("").asUint8Array());
  const bytes = redactPdf(mupdf, source, [{ boxes: [] }]);
  const { problems } = await checkPdf({
    bytes,
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(
    problems.map((p) => [
      p.page,
      p.problem.replace(/^stream \d+/u, "stream N"),
    ]),
    [
      [1, "stream N: unreadable syntax"],
      [1, "an image no page paints (30x20)"],
    ]
  );
});

test("checkPdf puts an image no page paints on the page holding more than it paints, or page 0", async () => {
  const built = new mupdf.PDFDocument();
  const image = (width, shade) => {
    const pixmap = new mupdf.Pixmap(
      mupdf.ColorSpace.DeviceRGB,
      [0, 0, width, 20],
      false
    );
    pixmap.clear(shade);
    return built.addImage(new mupdf.Image(pixmap));
  };
  const painted = image(30, 200);
  const pageWith = (xobjects) =>
    built.addObject({
      Contents: built.addStream(
        Uint8Array.from("q 30 0 0 20 72 100 cm /Im1 Do Q", (char) =>
          char.charCodeAt(0)
        ),
        {}
      ),
      MediaBox: [0, 0, 612, 792],
      Resources: { XObject: xobjects },
      Type: "Page",
    });
  built.insertPage(-1, pageWith({ Im1: painted }));
  built.insertPage(-1, pageWith({ Im1: painted, Im2: image(30, 90) }));
  built.insertPage(-1, pageWith({ Im1: painted }));
  built.getTrailer().get("Root").put("Extra", image(29, 90));
  const { problems } = await checkPdf({
    bytes: built.saveToBuffer("").asUint8Array(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(
    problems.map((p) => [p.page, p.problem]),
    [
      [2, "an image no page paints (30x20)"],
      [0, "an image no page paints (29x20)"],
    ]
  );
});

test("checkPdf reads every painted image's pixels", async () => {
  const sizes = [];
  const { hits } = await checkPdf({
    bytes: redacted,
    dictionary,
    documentOptions,
    ocrImage: ({ width, height, rgba }) => {
      sizes.push([width, height, rgba.length]);
      return Promise.resolve(`Scanned by ${STUDENT.first}`);
    },
    pdfjs,
    terms,
  });
  assert.deepEqual(sizes, [[100, 50, 20_000]]);
  assert.deepEqual(hits, [
    { kind: "name", page: 1, where: "image", word: "ottoline" },
  ]);
});

test("checkPdf reads an image once, and counts what it holds on every page that paints it", async () => {
  const source = new mupdf.PDFDocument();
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceGray,
    [0, 0, 16, 16],
    false
  );
  pixmap.clear(200);
  const image = source.addImage(new mupdf.Image(pixmap));
  for (const page of [1, 2]) {
    source.insertPage(
      -1,
      source.addPage(
        [0, 0, 200, 200],
        0,
        { XObject: { Im0: image } },
        `q ${page * 16} 0 0 16 0 0 cm /Im0 Do Q`
      )
    );
  }
  let reads = 0;
  const { hits } = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: () => {
      reads += 1;
      return Promise.resolve(`Drawn by ${STUDENT.first}`);
    },
    pdfjs,
    terms,
  });
  assert.equal(reads, 1);
  assert.deepEqual(
    hits.map(({ page, where }) => [page, where]),
    [
      [1, "image"],
      [2, "image"],
    ]
  );
});

test("checkPdf reads an image a tiling pattern paints, and counts it painted", async () => {
  const source = new mupdf.PDFDocument();
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceGray,
    [0, 0, 16, 16],
    false
  );
  pixmap.clear(200);
  const pattern = source.addStream("q 16 0 0 16 0 0 cm /Im0 Do Q", {
    BBox: [0, 0, 16, 16],
    PaintType: 1,
    PatternType: 1,
    Resources: { XObject: { Im0: source.addImage(new mupdf.Image(pixmap)) } },
    TilingType: 1,
    Type: "Pattern",
    XStep: 16,
    YStep: 16,
  });
  source.insertPage(
    -1,
    source.addPage(
      [0, 0, 200, 200],
      0,
      { Pattern: { P0: pattern } },
      "/Pattern cs /P0 scn 0 0 100 100 re f"
    )
  );
  const sizes = [];
  const result = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: ({ width, height }) => {
      sizes.push([width, height]);
      return Promise.resolve(`Drawn by ${STUDENT.first}`);
    },
    pdfjs,
    terms,
  });
  assert.deepEqual(sizes, [[16, 16]]);
  assert.deepEqual(result, {
    hits: [{ kind: "name", page: 1, where: "image", word: "ottoline" }],
    problems: [],
  });
});

test("checkPdf finds marked content in a tiling pattern, and takes a tag named TilingPattern for marked content alone", async () => {
  const source = new mupdf.PDFDocument();
  const pattern = source.addStream("/Span <</MCID 0>> BDC 0 0 8 8 re f EMC", {
    BBox: [0, 0, 16, 16],
    PaintType: 1,
    PatternType: 1,
    Resources: {},
    TilingType: 1,
    Type: "Pattern",
    XStep: 16,
    YStep: 16,
  });
  for (const content of [
    "/Pattern cs /P0 scn 0 0 100 100 re f",
    "/TilingPattern <</MCID 0>> BDC 0 0 10 10 re f EMC",
  ]) {
    source.insertPage(
      -1,
      source.addPage([0, 0, 200, 200], 0, { Pattern: { P0: pattern } }, content)
    );
  }
  const result = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: () => Promise.resolve(""),
    pdfjs,
    terms,
  });
  assert.deepEqual(result, {
    hits: [],
    problems: [
      { page: 1, problem: "marked content" },
      { page: 2, problem: "marked content" },
    ],
  });
});

test("checkPdf keeps a tiling pattern's matrix to the pattern, so small text after it is placed at its own size", async () => {
  const source = new mupdf.PDFDocument();
  const font = source.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const pattern = source.addStream("0.1 0 0 0.1 0 0 cm 0 0 100 100 re f\n", {
    BBox: [0, 0, 10, 10],
    PaintType: 1,
    PatternType: 1,
    Resources: {},
    TilingType: 1,
    Type: "Pattern",
    XStep: 10,
    YStep: 10,
  });
  source.insertPage(
    -1,
    source.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: font }, Pattern: { P1: pattern } },
      "/Pattern cs /P1 scn 72 600 100 100 re f 0 g\nBT /F1 6 Tf 72 500 Td (Footnote in six point) Tj ET\n"
    )
  );
  const { problems } = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(problems, []);
});

test("checkPdf blocks marked content that keeps its properties", async () => {
  const source = new mupdf.PDFDocument();
  source.insertPage(
    -1,
    source.addPage(
      [0, 0, 200, 200],
      0,
      { Properties: { P1: { Alt: "(Photo)" } } },
      "/Figure <</Alt (Photo)>> BDC 0 0 10 10 re f EMC\n/Figure /P1 BDC EMC\n"
    )
  );
  const marked = source.saveToBuffer("").asUint8Array().slice();
  const check = (bytes) =>
    checkPdf({
      bytes,
      dictionary,
      documentOptions,
      ocrImage: noText,
      pdfjs,
      terms,
    });
  assert.deepEqual((await check(marked)).problems, [
    { page: 1, problem: "marked content" },
  ]);
  const plain = redactPdf(mupdf, normalizePdf(mupdf, marked), []);
  assert.deepEqual(await check(plain), { hits: [], problems: [] });
});

/** The graphics states `problemsOfText` gives its pages, by name. */
const ALPHAS = { G0: { ca: 0 }, G1: { CA: 0 }, G2: { CA: 0, ca: 0 } };

/** The problems `checkPdf` gives for a file whose pages draw `contents`, each a content stream; `forms` are form XObject streams `/X0`, `/X1`, and so on. `/G0` sets fill alpha 0, `/G1` stroke alpha 0, and `/G2` both. */
async function problemsOfText(contents, forms = []) {
  const source = new mupdf.PDFDocument();
  const font = source.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const xobjects = Object.fromEntries(
    forms.map((form, i) => [
      `X${i}`,
      source.addStream(form, {
        BBox: [0, 0, 300, 300],
        Resources: { ExtGState: ALPHAS, Font: { F1: font } },
        Subtype: "Form",
        Type: "XObject",
      }),
    ])
  );
  for (const content of contents) {
    source.insertPage(
      -1,
      source.addPage(
        [0, 0, 300, 300],
        0,
        { ExtGState: ALPHAS, Font: { F1: font }, XObject: xobjects },
        content
      )
    );
  }
  const { problems } = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  return problems;
}

test("checkPdf finds text drawn invisible, fully transparent, or under 1 pt, on its page", async () => {
  const problems = await problemsOfText([
    "BT /F1 12 Tf 3 Tr 20 100 Td (Hidden) Tj ET",
    "/G0 gs BT /F1 12 Tf 20 100 Td (Gone) Tj ET",
    "BT /F1 0.5 Tf 20 100 Td (Tiny) Tj ET",
    "BT /F1 12 Tf 20 100 Td (Plain) Tj ET",
  ]);
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    [1, 2, 3].map((page) => ({ page, problem: "hidden text" }))
  );
});

test("checkPdf judges text by the alpha of the paint its render mode uses, so an outline over a transparent fill shows", async () => {
  const problems = await problemsOfText([
    "/G0 gs BT /F1 12 Tf 1 Tr 20 100 Td (Outline) Tj ET",
    "/G0 gs BT /F1 12 Tf 2 Tr 20 100 Td (Outline) Tj ET",
    "/G1 gs BT /F1 12 Tf 1 Tr 20 100 Td (Outline) Tj ET",
    "/G1 gs BT /F1 12 Tf 2 Tr 20 100 Td (Filled) Tj ET",
    "/G2 gs BT /F1 12 Tf 2 Tr 20 100 Td (Gone) Tj ET",
    "/G1 gs BT /F1 12 Tf 20 100 Td (Filled) Tj ET",
  ]);
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    [3, 5].map((page) => ({ page, problem: "hidden text" }))
  );
});

test("checkPdf takes a transparent copy on visible letters for the same text, and leaves mode 7 to the strip", async () => {
  const heading = "BT /F1 12 Tf 10 10 Td (Lantern Rover) Tj ET";
  const copy = (down) =>
    `/G0 gs BT /F1 12 Tf 10 ${10 - down} Td (Lantern Rover) Tj ET`;
  const problems = await problemsOfText(
    [
      "q 1 0 0 1 40 30 cm /X0 Do Q",
      "q 1 0 0 1 40 30 cm /X1 Do Q",
      "BT /F1 12 Tf 7 Tr 20 100 Td (Picture) Tj ET",
    ],
    [`${heading} ${copy(0)}`, `${heading} ${copy(20)}`]
  );
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    [{ page: 2, problem: "hidden text" }]
  );
});

test("checkPdf places text after spacing, scaling, leading, and a spaced array before it matches a copy", async () => {
  // The copy is placed with Tm and a TJ gap; the heading with Td, Tc, Tz and T*. Both land on the same boxes.
  const problems = await problemsOfText([
    [
      "BT /F1 10 Tf 20 100 Td 10 Tc 50 Tz 12 TL (ab) Tj T* [(c) -1000 (d)] TJ ET",
      "/G0 gs BT /F1 10 Tf 50 Tz 10 Tc 1 0 0 1 20 100 Tm (a) Tj 1 0 0 1 27.78 100 Tm (b) Tj 1 0 0 1 20 88 Tm (c) Tj 1 0 0 1 32.5 88 Tm (d) Tj ET",
    ].join(" "),
  ]);
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    []
  );
});

test("checkPdf places text under a negative font size as pdf.js paints it, turned half way round", async () => {
  // pdf.js draws it from the origin leftward and upside down; 1 pt is judged by the size's size.
  const widths = [667, 222, 556, 222, 556];
  const copies = [...widths.keys()].map((i) => {
    const end = widths
      .slice(0, i + 1)
      .reduce((sum, width) => sum + width * 0.012, 0);
    return `1 0 0 1 ${20 - end} 92.8 Tm (${"Plain"[i]}) Tj`;
  });
  const problems = await problemsOfText([
    "BT /F1 -12 Tf 20 100 Td (Plain) Tj ET",
    "BT /F1 -0.5 Tf 20 100 Td (Plain) Tj ET",
    `BT /F1 -12 Tf 20 100 Td (Plain) Tj ET /G0 gs BT /F1 12 Tf ${copies.join(" ")} ET`,
  ]);
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    [{ page: 2, problem: "hidden text" }]
  );
});

test("checkPdf places a Type3 font's glyphs by its own matrix", async () => {
  // Each glyph is 100 units wide under a 0.01 matrix: 10 pt at size 10, not 1 pt.
  const source = new mupdf.PDFDocument();
  const proc = source.addStream("100 0 0 0 100 100 d1 0 0 100 100 re f", {});
  const font = source.addObject({
    CharProcs: { a: proc },
    Encoding: { Differences: [97, "a"], Type: "Encoding" },
    FirstChar: 97,
    FontBBox: [0, 0, 100, 100],
    FontMatrix: [0.01, 0, 0, 0.01, 0, 0],
    LastChar: 97,
    Resources: {},
    Subtype: "Type3",
    Type: "Font",
    Widths: [100],
  });
  const apart = [0, 1, 2, 3]
    .map((i) => `BT /F1 10 Tf 1 0 0 1 ${20 + 10 * i} 100 Tm (a) Tj ET`)
    .join(" ");
  source.insertPage(
    -1,
    source.addPage(
      [0, 0, 300, 300],
      0,
      { ExtGState: { G0: { ca: 0 } }, Font: { F1: font } },
      `BT /F1 10 Tf 20 100 Td (aaaa) Tj ET /G0 gs ${apart}`
    )
  );
  const { problems } = await checkPdf({
    bytes: source.saveToBuffer("").asUint8Array().slice(),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(
    problems.filter(({ problem }) => problem === "hidden text"),
    []
  );
});

test("checkPdf blocks bytes pdf.js cannot open", async () => {
  const { problems } = await checkPdf({
    bytes: new TextEncoder().encode("not a pdf"),
    dictionary,
    documentOptions,
    ocrImage: noText,
    pdfjs,
    terms,
  });
  assert.deepEqual(problems, [{ page: 0, problem: "unreadable" }]);
});

test("imageViews reads a transparent image over white, without alpha, and as alpha", () => {
  const views = imageViews({
    data: new Uint8Array([9, 9, 9, 0, 0, 0, 0, 255]),
    height: 1,
    kind: 3,
    width: 2,
  });
  assert.deepEqual(
    views.map((v) => [...v.rgba]),
    [
      [255, 255, 255, 255, 0, 0, 0, 255],
      [9, 9, 9, 255, 0, 0, 0, 255],
      [255, 255, 255, 255, 0, 0, 0, 255],
    ]
  );
  const opaque = imageViews({
    data: new Uint8Array([9, 9, 9, 255]),
    height: 1,
    kind: 3,
    width: 1,
  });
  assert.equal(opaque.length, 1);
});

test("imageViews refuses pixel data shorter than the image", () => {
  assert.equal(
    imageViews({ data: new Uint8Array(3), height: 2, kind: 2, width: 1 }),
    null
  );
});

/** A PDF of objects given as text, numbered from 1. */
const objectsPdf = (...objects) =>
  new TextEncoder().encode(
    `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}%%EOF\n`
  );

test("scanRaw decodes escaped and UTF-16 strings before it searches", () => {
  const utf16 = [...STUDENT.first]
    .map((c) => `00${c.charCodeAt(0).toString(16)}`)
    .join("");
  for (const object of [
    "<< /A (Ott\\157line) >>",
    "<< /A (Otto\\\r\nline) >>",
    `<< /A <FEFF${utf16}> >>`,
  ]) {
    assert.deepEqual(
      rawHits(scanRaw(objectsPdf(object)), terms),
      ["ottoline"],
      object
    );
  }
});

test("rawHits counts a roster ID inside a decimal in a string, which holds no coordinates", () => {
  assert.deepEqual(rawHits({ strings: [`${STUDENT.id}.5`] }, terms), [
    STUDENT.id,
  ]);
  for (const file of [
    objectsPdf(`<< /A (${STUDENT.id}.5) >>`),
    streamPdf("", new TextEncoder().encode(`(72.${STUDENT.id}) Tj`)),
  ]) {
    assert.deepEqual(rawHits(scanRaw(file), terms), [STUDENT.id]);
  }
});

test("scanRaw counts an image as a mask only when an image names it", () => {
  const file = objectsPdf(
    "<< /Subtype /Image /Width 2 /Height 2 /Length 0 >>\nstream\n\nendstream",
    "<< /SMask 1 0 R >>"
  );
  assert.deepEqual(imageCounts(scanRaw(file)), [["2x2", 1]]);
});

test("scanRaw counts a mask an object other than an image also names, which a page can draw", () => {
  const image = (mask) =>
    `<< /Subtype /Image /Width 2 /Height 2 ${mask}/Length 0 >>\nstream\n\nendstream`;
  const masked = [image("/SMask 2 0 R "), image("")];
  assert.deepEqual(imageCounts(scanRaw(objectsPdf(...masked))), [["2x2", 1]]);
  assert.deepEqual(
    imageCounts(
      scanRaw(objectsPdf(...masked, "<< /XObject << /Im2 2 0 R >> >>"))
    ),
    [["2x2", 2]]
  );
});

test("scanRaw is not misled by a stream keyword inside a string", () => {
  const data = zlibSync(new TextEncoder().encode(`(${STUDENT.first}) Tj`));
  const head = new TextEncoder().encode(
    `%PDF-1.7\n1 0 obj\n<< /Note (x stream\n) /Filter /FlateDecode /Length ${data.length} >>\nstream\n`
  );
  const tail = new TextEncoder().encode("\nendstream\nendobj\n%%EOF\n");
  const scan = scanRaw(new Uint8Array([...head, ...data, ...tail]));
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(rawHits(scan, terms), ["ottoline"]);
});

test("scanRaw reports a JPEG whose JFIF segment holds a thumbnail", () => {
  const { problems } = scanRaw(buildThumbnail(mupdf));
  assert.deepEqual(
    problems.map((p) => p.problem.replace(/^image \d+: /u, "")),
    ["JPEG metadata"]
  );
  assert.deepEqual(
    scanRaw(normalizePdf(mupdf, buildThumbnail(mupdf))).problems,
    []
  );
});

test("scanRaw reports a JPEG still holding metadata or data after its end", () => {
  const { problems } = scanRaw(buildPhoto(mupdf));
  assert.ok(
    problems.some((p) => p.problem.endsWith("JPEG metadata")),
    JSON.stringify(problems)
  );
  assert.ok(
    problems.some((p) => p.problem.endsWith("data after the JPEG")),
    JSON.stringify(problems)
  );
  assert.deepEqual(
    scanRaw(normalizePdf(mupdf, buildPhoto(mupdf))).problems,
    []
  );
});

test("rawHits skips PDF names, so a student named Page passes, and reads strings", () => {
  const page = buildTerms(
    [{ ids: [], logins: [], names: ["Ottoline Page"] }],
    ""
  );
  const photo = normalizePdf(mupdf, buildPhoto(mupdf));
  assert.deepEqual(rawHits(scanRaw(photo), page), [], "/Type /Page");
  const note = new TextEncoder().encode(
    "%PDF-1.7\n1 0 obj\n<< /Type /Page /Note (Written by Page) >>\nendobj\n"
  );
  assert.deepEqual(rawHits(scanRaw(note), page), ["page"]);
});

test("rawHits finds a login written whole", () => {
  const login = buildTerms(
    [{ ids: [], logins: ["li-wu@oregonstate.edu"], names: ["Li Wu"] }],
    ""
  );
  assert.deepEqual(rawHits({ texts: ["ask li-wu today"] }, login), ["li-wu"]);
});

test("rawHits skips a number line too short for an ID, which PDF syntax is full of", () => {
  const numbers = buildTerms([], "2278\n541-555-0199");
  assert.deepEqual(rawHits({ texts: ["<< /Length 2278 >>"] }, numbers), []);
  assert.deepEqual(rawHits({ texts: ["(5415550199)"] }, numbers), [
    "5415550199",
  ]);
});
