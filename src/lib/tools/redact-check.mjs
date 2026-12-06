// The independent check of the PDF redaction tool (#738). pdf.js, a second
// PDF reader passed in, re-reads each redacted file: its text, metadata,
// outline, attachments, form fields, annotations, and the full pixels of
// every image a page paints. A raw scan reads every object and stream
// besides. Neither shares code with the redaction but the matcher, so a
// name MuPDF missed or left behind is found by a reader that did not miss
// it. Any hit or any problem blocks the file.

import { inflateSync, unzlibSync } from "fflate";
import { findMatches } from "./redact-match.mjs";

const latin1 = new TextDecoder("latin1");

/** Filters whose data is an image the raw scan searches as bytes. */
const IMAGE_FILTERS = new Set([
  "CCITTFaxDecode",
  "DCTDecode",
  "JBIG2Decode",
  "JPXDecode",
]);

const OBJECT_START = /(?<num>\d+)\s+\d+\s+obj\b/gu;
const STREAM_START = /\bstream\r?\n/gu;
const STREAM_END_AHEAD = /^\s*endstream/u;
const FILTER = /\/Filter\s*(?<filters>\/[^\s/<>[\]()]+|\[[^\]]*\])/u;
const DIRECT_LENGTH = /\/Length\s+(?<length>\d+)(?!\s+\d+\s+R)/u;
const INDIRECT_LENGTH = /\/Length\s+(?<num>\d+)\s+\d+\s+R/u;
const MASK_REF = /\/(?:S?Mask)\s+(?<num>\d+)\s+\d+\s+R/gu;
const IMAGE = /\/Subtype\s*\/Image\b/u;
const FONT_PROGRAM =
  /\/Length[123]\b|\/Subtype\s*\/(?:Type1C|CIDFontType0C|OpenType)\b/u;
const NAME = /\/(?<name>[^\s/<>[\]()]+)/gu;
const WIDTH = /\/Width\s+(?<value>\d+)/u;
const HEIGHT = /\/Height\s+(?<value>\d+)/u;

/** The value of an indirect integer object `num`, or null. */
function indirectNumber(text, num) {
  const match = new RegExp(
    `(?<!\\d)${num}\\s+\\d+\\s+obj\\s*(?<value>\\d+)\\s*endobj`,
    "u"
  ).exec(text);
  return match ? Number(match.groups.value) : null;
}

/** A stream's data decoded through `filters`, or null when it cannot be. */
function decode(data, filters) {
  if (filters.length === 0) {
    return data;
  }
  if (filters.length === 1 && filters[0] === "FlateDecode") {
    try {
      return unzlibSync(data);
    } catch {
      try {
        return inflateSync(data);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** One object's stream: its raw bytes and where the object ends. */
function streamData(bytes, text, dict, dataStart) {
  const direct = DIRECT_LENGTH.exec(dict);
  const indirect = INDIRECT_LENGTH.exec(dict);
  let length = null;
  if (direct) {
    length = Number(direct.groups.length);
  } else if (indirect) {
    length = indirectNumber(text, indirect.groups.num);
  }
  const after = length === null ? -1 : dataStart + length;
  if (after !== -1 && STREAM_END_AHEAD.test(text.slice(after, after + 20))) {
    return { data: bytes.subarray(dataStart, after), end: after };
  }
  const end = text.indexOf("endstream", dataStart);
  if (end === -1) {
    return null;
  }
  return { data: bytes.subarray(dataStart, end), end };
}

/** Records what one stream object holds into `scan`. */
function scanStream(scan, num, dict, data) {
  const filterMatch = FILTER.exec(dict);
  const filters = filterMatch
    ? [...filterMatch.groups.filters.matchAll(NAME)].map((m) => m.groups.name)
    : [];
  const isImage = IMAGE.test(dict);
  if (isImage) {
    const width = WIDTH.exec(dict);
    const height = HEIGHT.exec(dict);
    if (width && height) {
      scan.imageObjects.push({
        num,
        size: `${width.groups.value}x${height.groups.value}`,
      });
    } else {
      scan.problems.push(`image ${num}: no size`);
    }
  }
  if (filters.length === 1 && IMAGE_FILTERS.has(filters[0])) {
    scan.texts.push(latin1.decode(data));
    return;
  }
  const decoded = decode(data, filters);
  if (decoded === null) {
    scan.problems.push(`stream ${num}: ${filters.join(" ") || "unreadable"}`);
    return;
  }
  if (!(isImage || FONT_PROGRAM.test(dict))) {
    scan.texts.push(latin1.decode(decoded));
  }
}

/**
 * Every object of the file, read without a PDF library: `texts` holds each
 * object's dictionary, each decoded stream but image pixels and font
 * programs, and the raw bytes of each JPEG, JPEG 2000, JBIG2, or fax image
 * (where EXIF and XMP live); `images` counts, by "widthxheight", the image
 * objects that are not another image's mask. A stream the scan cannot
 * decode is a problem, never skipped.
 */
export function scanRaw(bytes) {
  const text = latin1.decode(bytes);
  const scan = { imageObjects: [], problems: [], texts: [] };
  const masks = new Set();
  OBJECT_START.lastIndex = 0;
  let match = OBJECT_START.exec(text);
  while (match) {
    const { num } = match.groups;
    const bodyStart = match.index + match[0].length;
    const objEnd = text.indexOf("endobj", bodyStart);
    STREAM_START.lastIndex = bodyStart;
    const stream = STREAM_START.exec(text);
    let next = objEnd === -1 ? text.length : objEnd;
    if (stream && (objEnd === -1 || stream.index < objEnd)) {
      const dict = text.slice(bodyStart, stream.index);
      scan.texts.push(dict);
      const data = streamData(bytes, text, dict, STREAM_START.lastIndex);
      if (data) {
        scanStream(scan, num, dict, data.data);
        next = data.end;
      } else {
        scan.problems.push(`stream ${num}: no end`);
      }
    } else {
      scan.texts.push(text.slice(bodyStart, next));
    }
    for (const ref of scan.texts.at(-1).matchAll(MASK_REF)) {
      masks.add(ref.groups.num);
    }
    OBJECT_START.lastIndex = next;
    match = OBJECT_START.exec(text);
  }
  const images = new Map();
  for (const { num, size } of scan.imageObjects) {
    if (!masks.has(num)) {
      images.set(size, (images.get(size) ?? 0) + 1);
    }
  }
  return { images, problems: scan.problems, texts: scan.texts };
}

const EMAIL =
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const TOKEN = /[\p{L}\p{N}]+/gu;
const MARKS = /\p{M}/gu;

/**
 * The roster terms the raw texts hold: whole words of four or more letters,
 * roster IDs, and any email. No typo or pattern match here: binary data
 * holds digit runs and letter runs by chance.
 */
export function rawHits(texts, terms) {
  const hits = new Set();
  for (const raw of texts) {
    const folded = raw.normalize("NFKD").replace(MARKS, "").toLowerCase();
    for (const [email] of folded.matchAll(EMAIL)) {
      hits.add(email);
    }
    for (const [token] of folded.matchAll(TOKEN)) {
      if (
        (token.length >= 4 && terms.exact.has(token)) ||
        terms.ids.has(token)
      ) {
        hits.add(token);
      }
    }
  }
  return [...hits];
}

/** Whether bit `x` of a row of packed bits, the first bit the highest, is set. */
const bitSet = (row, x) =>
  Math.floor(row[Math.floor(x / 8)] / 2 ** (7 - (x % 8))) % 2 === 1;

/**
 * A pdf.js image as RGBA pixels. pdf.js gives 1-bit images and stencil
 * masks packed eight pixels a byte, rows padded to a byte, a set bit white;
 * kind 2 is RGB and kind 3 RGBA.
 */
export function imageRgba(image) {
  const { width, height, kind, data } = image;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  if (kind === 3) {
    rgba.set(data.subarray(0, rgba.length));
    return { height, rgba, width };
  }
  const rowBytes = Math.ceil(width / 8);
  for (let y = 0; y < height; y += 1) {
    const row = data.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (kind === 2) {
        const from = (y * width + x) * 3;
        rgba.set(data.subarray(from, from + 3), at);
      } else if (!bitSet(row, x)) {
        rgba.fill(0, at, at + 3);
      }
    }
  }
  return { height, rgba, width };
}

/** A page's text from pdf.js items, each item followed by `between`. */
function joinItems(items, between) {
  let text = "";
  for (const item of items) {
    if (typeof item.str === "string") {
      text += item.str + (item.hasEOL ? "\n" : between);
    }
  }
  return text;
}

/** An image's size and a digest of its pixels, which tell two images apart. */
async function imageKey(image) {
  const digest = await crypto.subtle.digest("SHA-256", image.data);
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return `${image.width}x${image.height} ${hex}`;
}

/** A pdf.js object by id, page objects or shared ones. */
const pageObject = (page, id) =>
  new Promise((resolve) => {
    (id.startsWith("g_") ? page.commonObjs : page.objs).get(id, resolve);
  });

/** One image operator's image: `{ ref, image }`, `ref` null when inline. */
function imageOf(OPS, fn, arg) {
  if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
    return [{ ref: arg }];
  }
  if (
    fn === OPS.paintInlineImageXObject ||
    fn === OPS.paintInlineImageXObjectGroup
  ) {
    return [{ image: arg, ref: null }];
  }
  if (
    fn === OPS.paintImageMaskXObject ||
    fn === OPS.paintImageMaskXObjectRepeat
  ) {
    return typeof arg.data === "string"
      ? [{ ref: arg.data }]
      : [{ image: arg, ref: null }];
  }
  if (fn === OPS.paintImageMaskXObjectGroup) {
    return arg.map((image) => ({ image, ref: null }));
  }
  return [];
}

/**
 * The images one page paints: `{ image, object }`, `object` false for an
 * inline image, which lives in the content stream, not an object of its
 * own.
 */
async function paintedImages(pdfjs, page) {
  const ops = await page.getOperatorList();
  const found = ops.fnArray.flatMap((fn, k) =>
    imageOf(pdfjs.OPS, fn, (ops.argsArray[k] ?? [])[0])
  );
  return Promise.all(
    found.map(async ({ ref, image }) => ({
      image: ref === null ? image : await pageObject(page, ref),
      object: ref !== null,
    }))
  );
}

/** The problems with what a file carries beside its pages. */
async function documentProblems(pdf, record) {
  const problems = [];
  const meta = await pdf.getMetadata();
  if (meta.metadata) {
    problems.push("metadata");
  }
  for (const [key, value] of Object.entries(meta.info ?? {})) {
    if (typeof value === "string") {
      record(0, `info ${key}`, value);
    } else if (value && typeof value === "object") {
      problems.push(`info ${key}`);
    }
  }
  const [outline, attachments, fields] = await Promise.all([
    pdf.getOutline(),
    pdf.getAttachments(),
    pdf.getFieldObjects(),
  ]);
  if (outline) {
    problems.push("outline");
  }
  if (attachments) {
    problems.push("attachments");
  }
  if (fields) {
    problems.push("fields");
  }
  return problems;
}

/**
 * Checks one page: its annotations, its text, and the pixels of each image
 * it paints that `state.read` has not seen. Records painted image objects
 * in `state.painted`, by size, for the unpainted-image count.
 */
async function checkPage(pdfjs, pdf, number, state) {
  const page = await pdf.getPage(number);
  if ((await page.getAnnotations()).length > 0) {
    state.problems.push(`annotations on page ${number}`);
  }
  const { items } = await page.getTextContent();
  state.record(number, "text", joinItems(items, ""));
  state.record(number, "text", joinItems(items, " "));
  for (const { image, object } of await paintedImages(pdfjs, page)) {
    if (!image?.data) {
      state.problems.push(`unreadable image on page ${number}`);
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one image at a time, so a scanned file's pages never sit in memory together.
    const key = await imageKey(image);
    if (object) {
      const size = `${image.width}x${image.height}`;
      state.painted.set(size, (state.painted.get(size) ?? new Set()).add(key));
    }
    if (!state.read.has(key)) {
      state.read.add(key);
      state.record(number, "image", await state.ocrImage(imageRgba(image)));
    }
  }
  page.cleanup();
}

/**
 * Whether a redacted PDF is clean: `{ hits, problems }`, both empty when it
 * is. `hits` are `{ page, where, kind, word }` (page 0 for the file itself);
 * `problems` name what the check could not read or did not expect. pdf.js
 * comes in as `pdfjs` and its document options as `documentOptions`;
 * `ocrImage({ width, height, rgba })` resolves to the text it reads.
 */
export async function checkPdf({
  pdfjs,
  bytes,
  terms,
  dictionary,
  ocrImage,
  documentOptions = {},
}) {
  const hits = [];
  const seen = new Set();
  const record = (page, where, text) => {
    for (const { kind, word } of findMatches(text, terms, dictionary)) {
      const key = `${page} ${where} ${word}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ kind, page, where, word });
      }
    }
  };
  const raw = scanRaw(bytes);
  const problems = [...raw.problems];
  for (const word of rawHits(raw.texts, terms)) {
    hits.push({ kind: "raw", page: 0, where: "file", word });
  }
  const task = pdfjs.getDocument({
    ...documentOptions,
    data: bytes.slice(),
    isEvalSupported: false,
    isImageDecoderSupported: false,
    isOffscreenCanvasSupported: false,
  });
  try {
    const pdf = await task.promise;
    problems.push(...(await documentProblems(pdf, record)));
    // Distinct painted image objects by size, told apart by their pixels,
    // since pdf.js may give one image a new id on every page.
    const state = {
      ocrImage,
      painted: new Map(),
      problems,
      read: new Set(),
      record,
    };
    for (let number = 1; number <= pdf.numPages; number += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time, so a scanned file's pages never sit in memory together.
      await checkPage(pdfjs, pdf, number, state);
    }
    for (const [size, count] of raw.images) {
      if (count > (state.painted.get(size)?.size ?? 0)) {
        problems.push(`an image no page paints (${size})`);
      }
    }
  } catch {
    problems.push("unreadable");
  } finally {
    await task.destroy();
  }
  return { hits, problems };
}
