// The independent check of the PDF redaction tool (#738). pdf.js, a second
// PDF reader passed in, re-reads each redacted file: its text, metadata,
// outline, attachments, form fields, annotations, and the full pixels of
// every image a page paints. A raw scan reads every object and stream
// besides. Neither shares code with the redaction but the matcher, so a
// name MuPDF missed or left behind is found by a reader that did not miss
// it. Any hit or any problem blocks the file.

import { inflateSync, unzlibSync } from "fflate";
import {
  EMAIL,
  findMatches,
  isUpright,
  literalHits,
  plainFold,
} from "./redact-match.mjs";

const latin1 = new TextDecoder("latin1");

/** Filters whose data is an image the raw scan searches as bytes. */
const IMAGE_FILTERS = new Set([
  "CCITTFaxDecode",
  "DCTDecode",
  "JBIG2Decode",
  "JPXDecode",
]);

const OBJECT_START = /(?<num>\d+)\s+\d+\s+obj\b/gu;
const STREAM_END = /\bendstream\b/gu;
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
const XML = /\/Subtype\s*\/XML\b/u;
/** A PDF name token: structure ("/Type /Page"), never a person's name. */
const NAME_TOKEN = /\/[^\s()<>[\]{}/%]*/gu;

/**
 * PDF syntax without its name tokens, so a student named Page is not found
 * in every "/Type /Page". Strings are searched decoded besides.
 */
const withoutNames = (syntax) => syntax.replace(NAME_TOKEN, " ");

/** JPEG application segments that only describe the image, by marker and identifier. */
const JPEG_IMAGE_ONLY = new Map([
  [0xe0, "JFIF\0"],
  [0xe2, "ICC_PROFILE\0"],
  [0xee, "Adobe"],
]);
/** A JFIF segment's length with no thumbnail in it. */
const JFIF_LENGTH = 16;
/** What may follow a JPEG's end marker in a stream: line ends and padding. */
const PADDING = /^[\s\0]*$/u;

/** Whether marker `m` carries no length: a restart, TEM, a stuffed zero, or fill. */
const noLength = (m) =>
  m === 0x00 || m === 0x01 || m === 0xff || (m >= 0xd0 && m <= 0xd7);

/**
 * Whether the segment with marker `m`, identifier `id`, and `length` holds
 * more than the image: a comment, an application segment other than
 * JFIF, ICC, or Adobe's, or a JFIF segment with a thumbnail.
 */
function holdsMore(m, id, length) {
  if (m === 0xfe) {
    return true;
  }
  const kept = JPEG_IMAGE_ONLY.get(m);
  return (
    m >= 0xe0 &&
    m <= 0xef &&
    !(kept && id.startsWith(kept) && (m !== 0xe0 || length === JFIF_LENGTH))
  );
}

/**
 * A JPEG read marker by marker: `extras`, what it holds besides its image
 * ("JPEG metadata" for a comment, an application segment other than JFIF,
 * ICC, or Adobe's, or a JFIF thumbnail, anywhere in it; "data after the
 * JPEG" past its end marker; "JPEG unreadable" when its markers never
 * reach an end), and `parts`, the bytes text could hide in: every marker
 * segment and anything past the end, but not the compressed image after
 * each start of scan, whose bytes spell a name or an email by chance. An
 * unreadable JPEG is all one part.
 */
function readJpeg(data) {
  const unreadable = { extras: ["JPEG unreadable"], parts: [data] };
  const extras = new Set();
  const parts = [];
  let i = 2;
  let inScan = false;
  while (i + 1 < data.length) {
    const m = data[i + 1];
    if (data[i] !== 0xff || noLength(m)) {
      if (data[i] !== 0xff && !inScan) {
        return unreadable;
      }
      i += data[i] === 0xff && m !== 0xff ? 2 : 1;
      continue;
    }
    if (m === 0xd9) {
      const after = data.subarray(i + 2);
      if (!PADDING.test(latin1.decode(after))) {
        extras.add("data after the JPEG");
        parts.push(after);
      }
      return { extras: [...extras], parts };
    }
    const length = data[i + 2] * 256 + data[i + 3];
    if (holdsMore(m, latin1.decode(data.subarray(i + 4, i + 16)), length)) {
      extras.add("JPEG metadata");
    }
    parts.push(data.subarray(i, i + 2 + length));
    i += 2 + length;
    inScan = m === 0xda;
  }
  return unreadable;
}
const HEIGHT = /\/Height\s+(?<value>\d+)/u;

/** What a backslash and the character after it stand for in a PDF string. */
const ESCAPES = {
  "(": "(",
  ")": ")",
  "\\": "\\",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};
const OCTAL = /^[0-7]{1,3}/u;
const NOT_HEX = /[^0-9a-f]/giu;
const DELIMITER = /[\s()<>[\]{}/%]/u;
const EOL = /[\r\n]/u;

/** A string's bytes as text: UTF-16 when it says so, else Latin-1, no NULs. */
function stringText(bytes) {
  if (bytes.startsWith("\u00fe\u00ff") || bytes.startsWith("\u00ff\u00fe")) {
    const littleEnd = bytes.startsWith("\u00ff\u00fe");
    let text = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const [high, low] = littleEnd ? [i + 1, i] : [i, i + 1];
      text += String.fromCharCode(
        bytes.charCodeAt(high) * 256 + bytes.charCodeAt(low)
      );
    }
    return text;
  }
  return bytes.replaceAll("\u0000", "");
}

/** The escape at backslash `j`: the character it stands for and its length. */
function escapeAt(text, j) {
  const octal = OCTAL.exec(text.slice(j + 1, j + 4));
  if (octal) {
    return {
      length: octal[0].length + 1,
      value: String.fromCharCode(Number.parseInt(octal[0], 8) % 256),
    };
  }
  const next = text[j + 1] ?? "";
  // A backslash before a line end continues the string on the next line.
  if (next === "\r") {
    return { length: text[j + 2] === "\n" ? 3 : 2, value: "" };
  }
  if (next === "\n") {
    return { length: 2, value: "" };
  }
  return { length: 2, value: ESCAPES[next] ?? next };
}

/** The literal string opening at `i`: where it ends and its bytes. */
function literalString(text, i) {
  let depth = 0;
  let value = "";
  for (let j = i; j < text.length; j += 1) {
    const char = text[j];
    if (char === "\\") {
      const escaped = escapeAt(text, j);
      value += escaped.value;
      j += escaped.length - 1;
    } else if (char === "(") {
      depth += 1;
      if (depth > 1) {
        value += char;
      }
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return { end: j + 1, value };
      }
      value += char;
    } else {
      value += char;
    }
  }
  return { end: text.length, value };
}

/** The hex string opening at `i`: where it ends and its bytes. */
function hexString(text, i) {
  const close = text.indexOf(">", i);
  const end = close === -1 ? text.length : close + 1;
  const hex = text.slice(i + 1, end - 1).replace(NOT_HEX, "");
  let value = "";
  for (let k = 0; k < hex.length; k += 2) {
    value += String.fromCharCode(
      Number.parseInt(hex.slice(k, k + 2).padEnd(2, "0"), 16)
    );
  }
  return { end, value };
}

/**
 * Whether `word` stands as a keyword at `i`: delimited on both sides, and
 * not after a `/`, which makes it a name (`/endobj`).
 */
const keywordAt = (text, i, word) =>
  text.startsWith(word, i) &&
  (i === 0 || (DELIMITER.test(text[i - 1]) && text[i - 1] !== "/")) &&
  (i + word.length >= text.length || DELIMITER.test(text[i + word.length]));

/**
 * Reads PDF syntax from `from`, skipping comments and collecting every
 * string, decoded. With `keywords`, stops at the first `stream` or `endobj`
 * outside a string: `{ strings, keyword, at }`, `keyword` null at the end.
 */
function readSyntax(text, from, keywords) {
  const strings = [];
  let i = from;
  while (i < text.length) {
    const char = text[i];
    if (char === "%") {
      const eol = text.slice(i).search(EOL);
      i = eol === -1 ? text.length : i + eol;
    } else if (char === "(") {
      const string = literalString(text, i);
      strings.push(stringText(string.value));
      i = string.end;
    } else if (char === "<" && text[i + 1] === "<") {
      i += 2;
    } else if (char === "<") {
      const string = hexString(text, i);
      strings.push(stringText(string.value));
      i = string.end;
    } else if (keywords && keywordAt(text, i, "endobj")) {
      return { at: i, keyword: "endobj", strings };
    } else if (keywords && keywordAt(text, i, "stream")) {
      return { at: i, keyword: "stream", strings };
    } else {
      i += 1;
    }
  }
  return { at: text.length, keyword: null, strings };
}

/** Text-showing operators: each shows its last operand, TJ an array of pieces. */
const SHOWS = new Set(["Tj", "TJ", "'", '"']);
/**
 * The shows that go on from where the last one ended. Any other operator
 * ends a word: a move, a new line, or a change of font, color, or spacing.
 */
const JOINS = new Set(["Tj", "TJ"]);
/**
 * The largest TJ adjustment between two pieces read as one word, in
 * thousandths of a text unit: kerning inside a word moves less, a word
 * space mostly more. Shown text is also read as a page shows it by the
 * page check.
 */
const WORD_GAP = 200;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/u;
const REGULAR = /[^\s()<>[\]{}/%]/u;
/** A hex string: hex digits and white space only. A `<` before anything else is no string. */
const HEX_STRING = /<[\s0-9a-f]*>/iuy;
/**
 * The end of an inline image's data as the tool's output writes it: white
 * space, EI, then white space, a name, or an array. Bytes of the data
 * spelling EI beside anything else do not end it.
 */
const INLINE_END = /\sEI(?=[\s/[]|$)/gu;
/**
 * What MuPDF can write right after an inline image's EI, a name or an
 * array, that pdf.js and macOS Preview, or MuPDF itself, read as more of
 * the image, so the text after it is lost to them.
 */
const BARE_END = /[/[]/u;

/** Whether an operand, or an item of an array, is a string token. */
const isString = (item) => item?.type === "string";

/** One item of a TJ array as text: a piece, or a space for a word's adjustment. */
function pieceText(item) {
  if (isString(item)) {
    return item.value;
  }
  return Math.abs(item) >= WORD_GAP ? " " : "";
}

/** A TJ array's pieces as one string: a space where an adjustment is a word's. */
const piecesText = (array) => array.map(pieceText).join("");

/** The end of the run of regular characters, a name's or a keyword's, at `i`. */
function regularEnd(text, i) {
  let j = i + 1;
  while (j < text.length && REGULAR.test(text[j])) {
    j += 1;
  }
  return j;
}

/**
 * The token of a decoded stream at `i` and where the next one may start:
 * a string, decoded, with where it starts and ends; a number; an operator;
 * a bracket of an array or a dictionary; or none, for a name or any other
 * byte, a `<` that opens no string among them. A `%` opens no comment
 * here, so no string after one goes undecoded.
 */
function tokenAt(text, i) {
  const char = text[i];
  const pair = text.slice(i, i + 2);
  if (pair === "<<" || pair === ">>") {
    return { next: i + 2, token: { type: pair } };
  }
  HEX_STRING.lastIndex = i;
  if (char === "(" || (char === "<" && HEX_STRING.test(text))) {
    const string = char === "(" ? literalString(text, i) : hexString(text, i);
    const value = stringText(string.value);
    return {
      next: string.end,
      token: { end: string.end, start: i, type: "string", value },
    };
  }
  if (char === "[" || char === "]") {
    return { next: i + 1, token: { type: char } };
  }
  if (char === "/") {
    return { next: regularEnd(text, i), token: null };
  }
  if (!REGULAR.test(char)) {
    return { next: i + 1, token: null };
  }
  const next = regularEnd(text, i);
  const value = text.slice(i, next);
  return NUMBER.test(value)
    ? { next, token: { type: "number", value: Number(value) } }
    : { next, token: { type: "operator", value } };
}

/** Where the EI after an inline image's data, which starts at `from`, starts, or -1. */
function inlineDataEnd(text, from) {
  INLINE_END.lastIndex = from;
  const end = INLINE_END.exec(text);
  return end ? end.index + 1 : -1;
}

const isOperator = (token, op) =>
  token?.type === "operator" && token.value === op;

/**
 * The tokens of a decoded stream, as `tokenAt` reads them. An inline
 * image's data, from the ID after a BI to its EI, is pixels, so none of it
 * is read as a token. An ID no EI ends, or an EI before a name or an array
 * (`BARE_END`), is "unreadable", and the bytes after it are read on.
 */
function* contentTokens(text) {
  let i = 0;
  let image = false;
  while (i < text.length) {
    const { next, token } = tokenAt(text, i);
    if (token) {
      yield token;
    }
    i = next;
    if (isOperator(token, "BI")) {
      image = true;
    } else if (image && isOperator(token, "ID")) {
      image = false;
      const end = inlineDataEnd(text, next);
      if (end === -1 || BARE_END.test(text[end + 2] ?? "")) {
        yield { type: "unreadable" };
      }
      if (end !== -1) {
        i = end;
      }
    }
  }
}

/** Adds to `strings` the text of each string in an operand, a string or an array. */
const looseStrings = (strings, operand) =>
  strings.push(
    ...[operand]
      .flat()
      .filter(isString)
      .map((item) => item.value)
  );

/** Ends the text run being read, keeping it when it holds anything. */
function endRun(state) {
  if (state.run !== "") {
    state.runs.push(state.run);
    state.run = "";
  }
}

/**
 * An operator. One that is no show joining the last (`JOINS`) ends the run,
 * and a show adds its operand to it. An array no `]` closed and the other
 * operands are loose.
 */
function takeOperator(state, op) {
  looseStrings(state.strings, state.array ?? []);
  state.array = null;
  if (!JOINS.has(op)) {
    endRun(state);
  }
  const shown = SHOWS.has(op) ? state.operands.pop() : undefined;
  if (shown !== undefined) {
    const pieces = [shown].flat();
    state.run += piecesText(pieces);
    state.shown.push(...pieces.filter(isString));
  }
  for (const operand of state.operands) {
    looseStrings(state.strings, operand);
  }
  state.operands = [];
}

/** A token outside any dictionary: an operand, an array's bracket, or an operator. */
function takeOutside(state, token) {
  if (token.type === "string") {
    (state.array ?? state.operands).push(token);
  } else if (token.type === "[") {
    state.array ??= [];
  } else if (token.type === "]" && state.array) {
    state.operands.push(state.array);
    state.array = null;
  } else if (token.type === "number") {
    state.array?.push(token.value);
  } else if (token.type === "operator") {
    takeOperator(state, token.value);
  }
}

/** `text` with a space in place of each of `spans`, in order. */
function withoutSpans(text, spans) {
  let rest = "";
  let last = 0;
  for (const { end, start } of spans) {
    rest += `${text.slice(last, start)} `;
    last = end;
  }
  return rest + text.slice(last);
}

/**
 * Reads a decoded stream's tokens (`contentTokens`), with the text it
 * shows joined as a reader sees it. `runs` holds each run of shows joined
 * (`JOINS`), a TJ array's pieces joined across an adjustment under
 * WORD_GAP; `strings`, every other string; `syntax`, the stream without
 * the strings in `runs`. A piece of a longer word then counts only as that
 * word: a page showing "benchmark" drawn in two pieces does not show
 * "mark". Every string is in `runs` or `strings`, and every byte the
 * stream shows no text with stays in `syntax`, so none goes unsearched;
 * `unreadable` says an inline image's data has no end, or one other
 * readers cannot read past.
 */
function readContent(text) {
  const state = {
    array: null,
    depth: 0,
    operands: [],
    run: "",
    runs: [],
    shown: [],
    strings: [],
  };
  let unreadable = false;
  for (const token of contentTokens(text)) {
    if (token.type === "unreadable") {
      unreadable = true;
    } else if (token.type === "<<" || token.type === ">>") {
      state.depth = Math.max(0, state.depth + (token.type === "<<" ? 1 : -1));
    } else if (state.depth === 0) {
      takeOutside(state, token);
    } else if (token.type === "string") {
      state.strings.push(token.value);
    }
  }
  for (const operand of [...state.operands, state.array ?? []]) {
    looseStrings(state.strings, operand);
  }
  endRun(state);
  return {
    runs: state.runs,
    strings: state.strings,
    syntax: withoutSpans(text, state.shown),
    unreadable,
  };
}

/** Where a stream's data starts after the `stream` keyword at `at`, or -1. */
function streamDataStart(text, at) {
  const after = at + "stream".length;
  if (text.startsWith("\r\n", after)) {
    return after + 2;
  }
  return text[after] === "\n" || text[after] === "\r" ? after + 1 : -1;
}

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

/**
 * Records the bytes of a compressed image that can hold text, searched as
 * they are: a JPEG's segments, where EXIF and XMP live (`readJpeg`), and
 * the whole of a JPEG 2000 or JBIG2 image, which can carry boxes or
 * segments of text. A fax image's bytes are all pixels, so none are; a
 * fax stream that is no image is searched whole. A JPEG holding more than
 * its image is a problem.
 */
function scanImageBytes(scan, entry, { data, filter, isImage }) {
  if (filter === "DCTDecode") {
    const { extras, parts } = readJpeg(data);
    for (const extra of extras) {
      scan.problems.push({
        num: entry.num,
        problem: `image ${entry.num}: ${extra}`,
      });
    }
    entry.texts.push(...parts.map((part) => latin1.decode(part)));
  } else if (!(isImage && filter === "CCITTFaxDecode")) {
    entry.texts.push(latin1.decode(data));
  }
}

/** Records what one stream object holds into its `entry`, and its images and problems into `scan`. */
function scanStream(scan, entry, dict, data) {
  const { num } = entry;
  const filterMatch = FILTER.exec(dict);
  const filters = filterMatch
    ? [...filterMatch.groups.filters.matchAll(NAME)].map((m) => m.groups.name)
    : [];
  const isImage = IMAGE.test(dict);
  if (isImage) {
    for (const ref of dict.matchAll(MASK_REF)) {
      scan.masks.add(ref.groups.num);
    }
    const width = WIDTH.exec(dict);
    const height = HEIGHT.exec(dict);
    if (width && height) {
      scan.imageObjects.push({
        num,
        size: `${width.groups.value}x${height.groups.value}`,
      });
    } else {
      scan.problems.push({ num, problem: `image ${num}: no size` });
    }
  }
  if (filters.length === 1 && IMAGE_FILTERS.has(filters[0])) {
    scanImageBytes(scan, entry, { data, filter: filters[0], isImage });
    return;
  }
  const decoded = decode(data, filters);
  if (decoded === null) {
    scan.problems.push({
      num,
      problem: `stream ${num}: ${filters.join(" ") || "unreadable"}`,
    });
    return;
  }
  if (!(isImage || FONT_PROGRAM.test(dict))) {
    const content = latin1.decode(decoded);
    if (XML.test(dict)) {
      entry.strings.push(content, ...readSyntax(content, 0, false).strings);
    } else {
      const { runs, strings, syntax, unreadable } = readContent(content);
      entry.texts.push(withoutNames(syntax));
      entry.strings.push(...runs, ...strings);
      if (unreadable) {
        scan.problems.push({
          num,
          problem: `stream ${num}: unreadable syntax`,
        });
      }
    }
  }
}

/**
 * How many `endstream` keywords `text` holds from `from` to the start of
 * `match`, or to the end of `text` when `match` is null: a stretch the
 * walk skipped, which holds the end of each stream it read and all of any
 * stream it did not.
 */
const endsBetween = (text, from, match) =>
  (text.slice(from, match?.index ?? text.length).match(STREAM_END) ?? [])
    .length;

/**
 * The image objects of `scan` by "widthxheight": all but a mask that only
 * images name, since an object `named` holds, such as a resource
 * dictionary, can draw it.
 */
function drawableImages(scan, named) {
  const images = new Map();
  for (const { num, size } of scan.imageObjects) {
    if (!scan.masks.has(num) || named.has(num)) {
      images.set(size, [...(images.get(size) ?? []), num]);
    }
  }
  return images;
}

/**
 * Every object of the file, read without a PDF library. Each of
 * `objects` is `{ num, refs, strings, texts }`: `refs`, the objects its
 * dictionary points to (`refsIn`); `texts`, its dictionary, its stream
 * decoded but for image pixels, font programs, and XML, with the strings
 * it shows taken out (`readContent`), and the bytes of a compressed image that can
 * hold text (`scanImageBytes`); `strings`, every string in those,
 * decoded, the text a stream shows joined as a reader sees it, and an XML
 * stream whole. `strings` and `texts` hold every object's together;
 * `images` lists, by "widthxheight", the numbers of the image objects a
 * page could draw (`drawableImages`). A stream the scan cannot find or
 * decode is a problem, never skipped: each of `problems` is
 * `{ num, problem }`, `num` null when the problem is the file's.
 */
export function scanRaw(bytes) {
  const text = latin1.decode(bytes);
  const scan = {
    imageObjects: [],
    masks: new Set(),
    objects: [],
    problems: [],
  };
  const named = new Set();
  let streams = 0;
  OBJECT_START.lastIndex = 0;
  let match = OBJECT_START.exec(text);
  let ends = endsBetween(text, 0, match);
  while (match) {
    const { num } = match.groups;
    const bodyStart = match.index + match[0].length;
    const body = readSyntax(text, bodyStart, true);
    const dict = text.slice(bodyStart, body.at);
    const entry = {
      num,
      refs: refsIn(dict),
      strings: [...body.strings],
      texts: [withoutNames(dict)],
    };
    scan.objects.push(entry);
    if (!IMAGE.test(dict)) {
      for (const ref of entry.refs) {
        named.add(ref);
      }
    }
    let next = body.at;
    if (body.keyword === "stream") {
      streams += 1;
      const start = streamDataStart(text, body.at);
      const data = start === -1 ? null : streamData(bytes, text, dict, start);
      if (data) {
        scanStream(scan, entry, dict, data.data);
        next = data.end;
      } else {
        scan.problems.push({ num, problem: `stream ${num}: no data` });
      }
    }
    OBJECT_START.lastIndex = next;
    match = OBJECT_START.exec(text);
    ends += endsBetween(text, next, match);
  }
  if (ends !== streams) {
    scan.problems.push({ num: null, problem: "stream count" });
  }
  return {
    images: drawableImages(scan, named),
    objects: scan.objects,
    problems: scan.problems,
    strings: scan.objects.flatMap((entry) => entry.strings),
    texts: scan.objects.flatMap((entry) => entry.texts),
  };
}

const REF = /(?<num>\d+)\s+\d+\s+R\b/gu;

/** The object numbers a dictionary points to. */
const refsIn = (dict) =>
  new Set([...dict.matchAll(REF)].map((m) => m.groups.num));

/**
 * For each object, the numbers of the pages that hold it: the page's own
 * object, given in `pageObjects` by page, and every object it points to,
 * through the objects between (`refsIn`) but never another page, so the
 * page tree's inherited resources count and its other pages do not. An
 * object no page holds, such as the file's catalog, is missing.
 */
export function pagesHolding(objects, pageObjects) {
  const refs = new Map(objects.map((entry) => [entry.num, entry.refs]));
  const pages = new Set(pageObjects);
  const holding = new Map();
  for (const [index, start] of pageObjects.entries()) {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length > 0) {
      for (const next of refs.get(queue.pop()) ?? []) {
        if (!(seen.has(next) || pages.has(next))) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    for (const num of seen) {
      holding.set(num, [...(holding.get(num) ?? []), index + 1]);
    }
  }
  return holding;
}

const TOKEN = /[\p{L}\p{N}]+/gu;
const DIGIT = /\d/u;

/** Whether the token at `at` is one side of a decimal number, as "72.5" is. */
const inDecimal = (text, at, length) =>
  (text[at - 1] === "." && DIGIT.test(text[at - 2] ?? "")) ||
  (text[at + length] === "." && DIGIT.test(text[at + length + 1] ?? ""));

/**
 * The roster terms a raw scan (`scanRaw`) holds: whole words of four or
 * more letters, roster IDs, logins written whole, and any email. No typo
 * or pattern match here: binary data holds digit runs and letter runs by
 * chance. A roster ID inside a decimal number in `texts` does not count:
 * PDF syntax is full of coordinates like 72.123456, and no ID is written
 * that way. `strings` hold no coordinates, so every ID there counts.
 */
export function rawHits({ strings = [], texts = [] }, terms) {
  const hits = new Set();
  const search = (raw, isSyntax) => {
    const folded = plainFold(raw);
    for (const [email] of folded.matchAll(EMAIL)) {
      hits.add(email);
    }
    for (const { literal } of literalHits(folded, terms)) {
      hits.add(literal);
    }
    for (const { 0: token, index } of folded.matchAll(TOKEN)) {
      if (
        (token.length >= 4 && terms.exact.has(token)) ||
        (terms.ids.has(token) &&
          !(isSyntax && inDecimal(folded, index, token.length)))
      ) {
        hits.add(token);
      }
    }
  };
  for (const raw of texts) {
    search(raw, true);
  }
  for (const raw of strings) {
    search(raw, false);
  }
  return [...hits];
}

/** Whether bit `x` of a row of packed bits, the first bit the highest, is set. */
const bitSet = (row, x) =>
  Math.floor(row[Math.floor(x / 8)] / 2 ** (7 - (x % 8))) % 2 === 1;

/** Pixels per channel count, by pdf.js image kind: 1-bit, RGB, RGBA. */
const CHANNELS = { 2: 3, 3: 4 };

/** The bytes a pdf.js image of this size and kind holds. */
function expectedBytes({ width, height, kind }) {
  return CHANNELS[kind]
    ? width * height * CHANNELS[kind]
    : Math.ceil(width / 8) * height;
}

/** An opaque view of an RGBA image, each pixel made by `pixel(r, g, b, a)`. */
function rgbaView({ width, height, data }, pixel) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < rgba.length; at += 4) {
    const [r, g, b] = pixel(data[at], data[at + 1], data[at + 2], data[at + 3]);
    rgba.set([r, g, b, 255], at);
  }
  return { height, rgba, width };
}

const overWhite = (r, g, b, a) =>
  [r, g, b].map((c) => (c * a) / 255 + 255 * (1 - a / 255));

/**
 * A pdf.js image as the opaque RGBA views OCR reads, or null when its data
 * is short of its size. pdf.js gives 1-bit images and stencil masks packed
 * eight pixels a byte, rows padded to a byte, a set bit white; kind 2 is
 * RGB and kind 3 RGBA. An RGBA image with any transparency gives three
 * views, since each can hide what the others show: laid over white, its RGB
 * with the alpha ignored, and its alpha as gray.
 */
export function imageViews(image) {
  const { width, height, kind, data } = image;
  if (!data || data.length < expectedBytes(image)) {
    return null;
  }
  if (kind === 3) {
    let transparent = false;
    for (let at = 3; at < width * height * 4 && !transparent; at += 4) {
      transparent = data[at] < 255;
    }
    if (!transparent) {
      return [rgbaView(image, (r, g, b) => [r, g, b])];
    }
    return [
      rgbaView(image, overWhite),
      rgbaView(image, (r, g, b) => [r, g, b]),
      rgbaView(image, (_r, _g, _b, a) => [255 - a, 255 - a, 255 - a]),
    ];
  }
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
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
  return [{ height, rgba, width }];
}

/**
 * The box, on the page as shown, of a pdf.js text item, or null when its
 * glyphs do not stand upright there (`isUpright`), as only upright glyphs
 * join as a comb's cells: the item runs `width` along its baseline from
 * its origin and `height` up from it, in the space of its `transform`,
 * which `view`, the page's viewport transform, takes to the page turned as
 * its rotation shows it, as MuPDF's quads are.
 */
function itemBox(item, view) {
  const [a, b, c, d, e, f] = item.transform;
  // The baseline on the page as shown; its height is left out, as
  // `isUpright` reads none.
  if (!isUpright([view[0] * a + view[2] * b, view[1] * a + view[3] * b])) {
    return null;
  }
  const along = Math.hypot(a, b) || 1;
  const up = Math.hypot(c, d) || 1;
  const run = [(a / along) * item.width, (b / along) * item.width];
  const rise = [(c / up) * item.height, (d / up) * item.height];
  const corners = [
    [e, f],
    [e + run[0], f + run[1]],
    [e + rise[0], f + rise[1]],
    [e + run[0] + rise[0], f + run[1] + rise[1]],
  ].map(([x, y]) => [
    view[0] * x + view[2] * y + view[4],
    view[1] * x + view[3] * y + view[5],
  ]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * A page's text from pdf.js items, each item followed by `between`: `text`,
 * and `boxOf(i)`, the box of the item unit `i` is in on the page as shown
 * (`itemBox`, through `view`, the page's viewport transform), or null for
 * a unit between items or in an item not upright.
 */
function joinItems(items, between, view) {
  let text = "";
  const boxes = [];
  for (const item of items) {
    if (typeof item.str === "string") {
      const box = itemBox(item, view);
      const after = item.hasEOL ? "\n" : between;
      text += item.str + after;
      boxes.push(
        ...new Array(item.str.length).fill(box),
        ...new Array(after.length).fill(null)
      );
    }
  }
  return { boxOf: (i) => boxes[i] ?? null, text };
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
 * An operator list's operators as `[fn, args]`, each tiling pattern's
 * own included: pdf.js gives a pattern's operator list as the third
 * argument of the color operator that sets it. A pattern's operators come
 * between a save and a restore of their own, as it is drawn, so a matrix
 * or graphics state it sets does not reach the operators after it.
 */
function operatorsIn(OPS, ops) {
  return ops.fnArray.flatMap((fn, k) => {
    const args = ops.argsArray[k] ?? [];
    const sets =
      fn === OPS.setFillColorN || fn === OPS.setStrokeColorN
        ? args[0] === "TilingPattern"
        : false;
    return [
      [fn, args],
      ...(sets
        ? [[OPS.save, []], ...operatorsIn(OPS, args[2]), [OPS.restore, []]]
        : []),
    ];
  });
}

const IDENTITY = [1, 0, 0, 1, 0, 0];

/** The matrix that applies `a`, then `b`: both `[a, b, c, d, e, f]`. */
const multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];

/** A text matrix moved by `x`, `y` in its own space. */
const moved = (matrix, x, y) => multiply([1, 0, 0, 1, x, y], matrix);

/** A glyph's box in device space: the corners of `[x0, y0, x1, y1]` in text space, through `matrix`. */
function deviceBox(matrix, [x0, y0, x1, y1]) {
  const xs = [];
  const ys = [];
  for (const [x, y] of [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ]) {
    xs.push(x * matrix[0] + y * matrix[2] + matrix[4]);
    ys.push(x * matrix[1] + y * matrix[3] + matrix[5]);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The area two boxes `[x0, y0, x1, y1]` share. */
const overlap = (a, b) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * Whether text drawn in the graphics state `state` paints at alpha 0 the
 * paint its render mode uses: the fill in modes 0 and 4, the stroke in 1
 * and 5, both in 2 and 6. An outline over a fill at alpha 0 shows.
 */
function paintsNothing({ fillAlpha, mode, strokeAlpha }) {
  const paint = mode % 4;
  if (paint === 0) {
    return fillAlpha === 0;
  }
  if (paint === 1) {
    return strokeAlpha === 0;
  }
  return paint === 2 && fillAlpha === 0 && strokeAlpha === 0;
}

/** Sets `key` of the graphics state `t.state` to `value`. */
const setState = (t, key, value) => {
  t.state = { ...t.state, [key]: value };
};

/** Sets the line and text matrices of `t` to `matrix`. */
const setMatrix = (t, matrix) => {
  t.lineMatrix = matrix;
  t.textMatrix = matrix;
};

/** Starts a new text line `x`, `y` from the last. */
const moveLine = (t, x, y) => setMatrix(t, moved(t.lineMatrix, x, y));

/** Pushes the graphics state, with `ctm` as the new one if given. */
function pushState(t, ctm = t.state.ctm) {
  t.saved.push(t.state);
  setState(t, "ctm", ctm);
}

/**
 * Adds the glyphs of one show operator's `items` to `t`, moving the text
 * matrix past each. A negative font size is pdf.js's `direction` -1: it
 * draws that text turned half way round, from the origin leftward, with the
 * letter spacing still adding to the advance, so `turn` flips the scale and
 * the box's rise and fall, and the spacing's sign.
 */
function showItems(t, items) {
  const { state } = t;
  const turn = state.direction;
  const across = state.scale * turn;
  for (const item of items) {
    if (typeof item === "number") {
      t.textMatrix = moved(
        t.textMatrix,
        (-item / 1000) * state.size * across,
        0
      );
      continue;
    }
    const advance =
      item.width * state.unit * state.size +
      (state.charSpace + (item.isSpace ? state.wordSpace : 0)) * turn;
    const to = multiply(t.textMatrix, state.ctm);
    if (item.unicode?.trim()) {
      t.glyphs.push({
        box: deviceBox(to, [
          0,
          state.rise - (turn > 0 ? 0.2 : 0.8) * state.size,
          advance * across,
          state.rise + (turn > 0 ? 0.8 : 0.2) * state.size,
        ]),
        char: item.unicode,
        hidden:
          state.mode === 3 ||
          paintsNothing(state) ||
          state.size * Math.hypot(to[2], to[3]) < 1,
      });
    }
    t.textMatrix = moved(t.textMatrix, advance * across, 0);
  }
}

/** What each operator of `OPS` that places text does to the placer's state `t`, given its `args`. */
const placerSteps = (OPS, unitOf) =>
  new Map([
    [OPS.save, (t) => pushState(t)],
    [
      OPS.paintFormXObjectBegin,
      (t, args) => pushState(t, multiply(args[0] ?? IDENTITY, t.state.ctm)),
    ],
    [OPS.restore, (t) => setPopped(t)],
    [OPS.paintFormXObjectEnd, (t) => setPopped(t)],
    [
      OPS.transform,
      (t, args) => setState(t, "ctm", multiply(args, t.state.ctm)),
    ],
    [OPS.beginText, (t) => setMatrix(t, IDENTITY)],
    [
      OPS.setFont,
      (t, args) => {
        setState(t, "size", Math.abs(args[1]));
        setState(t, "direction", args[1] < 0 ? -1 : 1);
        setState(t, "unit", unitOf(args[0]));
      },
    ],
    [OPS.setTextMatrix, (t, args) => setMatrix(t, [...args[0]])],
    [OPS.moveText, (t, args) => moveLine(t, args[0], args[1])],
    [
      OPS.setLeadingMoveText,
      (t, args) => {
        setState(t, "leading", -args[1]);
        moveLine(t, args[0], args[1]);
      },
    ],
    [OPS.setLeading, (t, args) => setState(t, "leading", args[0])],
    [OPS.nextLine, (t) => moveLine(t, 0, -t.state.leading)],
    [OPS.setCharSpacing, (t, args) => setState(t, "charSpace", args[0])],
    [OPS.setWordSpacing, (t, args) => setState(t, "wordSpace", args[0])],
    [OPS.setHScale, (t, args) => setState(t, "scale", args[0] / 100)],
    [OPS.setTextRise, (t, args) => setState(t, "rise", args[0])],
    [OPS.setTextRenderingMode, (t, args) => setState(t, "mode", args[0])],
    [
      OPS.setGState,
      (t, args) => {
        for (const [key, value] of args[0]) {
          if (key === "ca") {
            setState(t, "fillAlpha", value);
          }
          if (key === "CA") {
            setState(t, "strokeAlpha", value);
          }
        }
      },
    ],
    [OPS.showText, (t, args) => showItems(t, args[0])],
    [OPS.showSpacedText, (t, args) => showItems(t, args[0])],
  ]);

/** Restores the graphics state `t` last pushed, if any. */
function setPopped(t) {
  t.state = t.saved.pop() ?? t.state;
}

/**
 * The text a list of operators `list` (`operatorsIn`) shows, glyph by
 * glyph: `{ char, box, hidden }`, the box in device space, from 0.2 em below
 * the baseline to 0.8 em above it and one advance across. `hidden` is a glyph
 * shown in render mode 3, at alpha 0 on the paint its mode uses
 * (`paintsNothing`), or under 1 pt tall; mode 7 is not, since only pixels tell
 * whether clip text shows. This follows the operators pdf.js draws with
 * (`placerSteps`): the graphics state's save, restore, and matrices (forms
 * included), and the text state's matrix, moves, size, spacing, scale, and
 * rise. `unitOf(id)` is a font's glyph space in em, 1/1000 unless the font
 * is a Type3 one with its own matrix. A pattern's operators come inside a
 * save and restore of their own (`operatorsIn`), which keep all of what
 * they set but the text matrix from the operators after them.
 */
function placeGlyphs(OPS, list, unitOf) {
  const t = {
    glyphs: [],
    lineMatrix: IDENTITY,
    saved: [],
    state: {
      charSpace: 0,
      ctm: IDENTITY,
      direction: 1,
      fillAlpha: 1,
      leading: 0,
      mode: 0,
      rise: 0,
      scale: 1,
      size: 0,
      strokeAlpha: 1,
      unit: 0.001,
      wordSpace: 0,
    },
    textMatrix: IDENTITY,
  };
  const steps = placerSteps(OPS, unitOf);
  for (const [fn, args] of list) {
    steps.get(fn)?.(t, args);
  }
  return t.glyphs;
}

/**
 * Whether `glyphs` (`placeGlyphs`) hold text a reader gets and no one sees:
 * a hidden glyph, unless it shares at least half its box with a glyph of the
 * same character that is not hidden, as Chrome's heading and its
 * transparent copy do.
 */
function hasHiddenText(glyphs) {
  const shown = new Map();
  for (const { box, char, hidden } of glyphs) {
    if (!hidden) {
      shown.set(char, [...(shown.get(char) ?? []), box]);
    }
  }
  return glyphs.some(({ box, char, hidden }) => {
    if (!hidden) {
      return false;
    }
    const area = (box[2] - box[0]) * (box[3] - box[1]);
    return !(shown.get(char) ?? []).some(
      (other) => area > 0 && overlap(box, other) >= area / 2
    );
  });
}

/**
 * Each font `ops` sets, as the size of its glyph space in em: pdf.js's own
 * matrix for a font that has one (Type3), else 1/1000.
 */
function fontUnits(page, OPS, ops) {
  const units = new Map();
  for (const [fn, args] of operatorsIn(OPS, ops)) {
    if (fn === OPS.setFont && !units.has(args[0])) {
      const font = page.commonObjs.has(args[0])
        ? page.commonObjs.get(args[0])
        : null;
      units.set(args[0], font?.fontMatrix?.[0] ?? 0.001);
    }
  }
  return units;
}

/** Each image operator's image in an operator list `ops` (`imageOf`). */
const imagesIn = (OPS, ops) =>
  operatorsIn(OPS, ops).flatMap(([fn, args]) => imageOf(OPS, fn, args[0]));

/**
 * The images a page paints, from its operator list `ops` (`imagesIn`):
 * `{ image, object }`, `object` false for an inline image, which lives in
 * the content stream, not an object of its own.
 */
function paintedImages(pdfjs, page, ops) {
  const found = imagesIn(pdfjs.OPS, ops);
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

/** What OCR reads in each view of `image` (`imageViews`), or null when its pixels cannot be read. */
async function imageTexts(ocrImage, image) {
  const views = imageViews(image);
  if (!views) {
    return null;
  }
  const texts = [];
  for (const view of views) {
    // biome-ignore lint/performance/noAwaitInLoops: one view at a time, as with the images.
    texts.push(await ocrImage(view));
  }
  return texts;
}

/** Adds `value` to the set `map` holds at `at`. */
const addTo = (map, at, value) =>
  map.set(at, (map.get(at) ?? new Set()).add(value));

/**
 * Checks one page: its annotations, marked content that keeps its
 * properties (alternate or actual text a reader never shows), its text, and
 * the pixels of each image it paints. OCR reads an image once
 * (`state.read`), and what it reads counts on every page that paints it.
 * Records painted image objects in `state.painted`, by size, and in
 * `state.paintedOn`, by page and size, for the unpainted-image count.
 * pdf.js lists the marked content of a page, its forms, and its tiling
 * patterns (`operatorsIn`), but not a marked point's or a Type3 glyph's:
 * those are left to the redaction, which makes them all plain.
 */
async function checkPage(pdfjs, pdf, number, state) {
  const page = await pdf.getPage(number);
  state.pageObjects.push(String(page.ref?.num));
  if ((await page.getAnnotations()).length > 0) {
    state.problems.push({ page: number, problem: "annotations" });
  }
  const ops = await page.getOperatorList();
  const marked = operatorsIn(pdfjs.OPS, ops).some(
    ([fn]) => fn === pdfjs.OPS.beginMarkedContentProps
  );
  if (marked) {
    state.problems.push({ page: number, problem: "marked content" });
  }
  const units = fontUnits(page, pdfjs.OPS, ops);
  const glyphs = placeGlyphs(
    pdfjs.OPS,
    operatorsIn(pdfjs.OPS, ops),
    (id) => units.get(id) ?? 0.001
  );
  if (hasHiddenText(glyphs)) {
    state.problems.push({ page: number, problem: "hidden text" });
  }
  const { items } = await page.getTextContent();
  const view = page.getViewport({ scale: 1 }).transform;
  state.record(number, "text", joinItems(items, "", view).text);
  // Only the spaced join reads a comb field's cells as one word: the bare
  // one glues the first cell to an item before it on no line end of its own.
  const spaced = joinItems(items, " ", view);
  state.record(number, "text", spaced.text, spaced.boxOf);
  for (const { image, object } of await paintedImages(pdfjs, page, ops)) {
    if (!image?.data) {
      state.problems.push({ page: number, problem: "unreadable image" });
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one image at a time, so a scanned file's pages never sit in memory together.
    const key = await imageKey(image);
    if (object) {
      const size = `${image.width}x${image.height}`;
      addTo(state.painted, size, key);
      addTo(state.paintedOn, `${number} ${size}`, key);
    }
    if (!state.read.has(key)) {
      state.read.set(key, await imageTexts(state.ocrImage, image));
    }
    const texts = state.read.get(key);
    if (!texts) {
      state.problems.push({ page: number, problem: "unreadable image" });
      continue;
    }
    for (const text of texts) {
      state.record(number, "image", text);
    }
  }
  page.cleanup();
}

/**
 * The sizes of `images` (`scanRaw`) that more objects have than `painted`
 * holds distinct painted images, each with those objects' numbers.
 */
const unpaintedImages = (images, painted) =>
  [...images]
    .filter(([size, nums]) => nums.length > (painted.get(size)?.size ?? 0))
    .map(([size, nums]) => ({ nums, size }));

/**
 * The raw scan's `problems`, each on the pages holding its object
 * (`pagesOf`), and each size of `unpainted` on every page that holds more
 * images of that size than it paints (`paintedOn`), which the page holding
 * the unpainted one does: page 0 when no page holds one.
 */
function heldProblems(problems, unpainted, pagesOf, paintedOn) {
  const held = problems.flatMap(({ num, problem }) =>
    pagesOf(num).map((page) => ({ page, problem }))
  );
  for (const { nums, size } of unpainted) {
    const counts = new Map();
    for (const page of nums.flatMap(pagesOf)) {
      counts.set(page, (counts.get(page) ?? 0) + 1);
    }
    for (const [page, count] of counts) {
      if (count > (paintedOn.get(`${page} ${size}`)?.size ?? 0)) {
        held.push({ page, problem: `an image no page paints (${size})` });
      }
    }
  }
  return held;
}

/**
 * Whether a redacted PDF is clean: `{ hits, problems }`, both empty when it
 * is. `hits` are `{ page, where, kind, word }`; one the raw scan found is
 * on each page that holds its object (`pagesHolding`), or page 0 when no
 * page does. `problems`, `{ page, problem }`, name what the check could
 * not read or did not expect, on the page it is on, or on each page that
 * holds its object, or page 0, as a hit is; an image no page paints goes
 * on each page that holds more images of its size than it paints. pdf.js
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
  const record = (page, where, text, boxOf = null) => {
    for (const { kind, word } of findMatches(
      text,
      terms,
      dictionary,
      boxOf && { boxOf }
    )) {
      const key = `${page} ${where} ${word}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ kind, page, where, word });
      }
    }
  };
  const raw = scanRaw(bytes);
  const problems = [];
  const fileProblem = (problem) => problems.push({ page: 0, problem });
  const pageObjects = [];
  let unpainted = [];
  const paintedOn = new Map();
  const task = pdfjs.getDocument({
    ...documentOptions,
    data: bytes.slice(),
    isEvalSupported: false,
    isImageDecoderSupported: false,
    isOffscreenCanvasSupported: false,
  });
  try {
    const pdf = await task.promise;
    for (const problem of await documentProblems(pdf, record)) {
      fileProblem(problem);
    }
    // Distinct painted image objects by size, told apart by their pixels,
    // since pdf.js may give one image a new id on every page.
    const state = {
      ocrImage,
      painted: new Map(),
      paintedOn,
      problems,
      pageObjects,
      read: new Map(),
      record,
    };
    for (let number = 1; number <= pdf.numPages; number += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time, so a scanned file's pages never sit in memory together.
      await checkPage(pdfjs, pdf, number, state);
    }
    unpainted = unpaintedImages(raw.images, state.painted);
  } catch {
    fileProblem("unreadable");
  } finally {
    await task.destroy();
  }
  const holding = pagesHolding(raw.objects, pageObjects);
  const pagesOf = (num) => holding.get(num) ?? [0];
  problems.push(...heldProblems(raw.problems, unpainted, pagesOf, paintedOn));
  for (const entry of raw.objects) {
    for (const word of rawHits(entry, terms)) {
      for (const page of pagesOf(entry.num)) {
        const key = `${page} file ${word}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({ kind: "raw", page, where: "file", word });
        }
      }
    }
  }
  return { hits, problems };
}
