// Content streams as bytes, for the PDF redaction tool (#738). Marked
// content loses its properties: a content stream's `BDC` and `DP` carry a
// property list, where alternate text, actual text, and expansions sit,
// and no reader shows it as page text. Each becomes its plain form, `BMC`
// or `MP`, with the tag kept. Pure functions on bytes: a content stream's
// strings are bytes in any encoding, so it is never decoded to text.

const WHITE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMITERS = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));
const code = (char) => char.charCodeAt(0);
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/u;
const VALUES = new Set(["false", "null", "true"]);
const HEX = new Set([..."0123456789ABCDEFabcdef"].map(code));
/** Each opening delimiter's closing one. */
const CLOSES = new Map([
  [code("["), code("]")],
  [code("<"), code(">")],
]);

/** Each marked-content operator with properties, and its plain form. */
const PLAIN = new Map([
  ["BDC", " BMC"],
  ["DP", " MP"],
]);

/** Samples per pixel in each color space an inline image can name itself. */
const SAMPLES = new Map([
  ["CMYK", 4],
  ["DeviceCMYK", 4],
  ["DeviceGray", 1],
  ["DeviceRGB", 3],
  ["G", 1],
  ["I", 1],
  ["Indexed", 1],
  ["RGB", 3],
]);

/**
 * The marker that ends each filter's data, by the filter's names. No data
 * byte is the marker's first, so MuPDF's decoder stops there and reads the
 * marker's length, whatever follows.
 */
const FILTER_ENDS = new Map([
  ["A85", "~>"],
  ["AHx", ">"],
  ["ASCII85Decode", "~>"],
  ["ASCIIHexDecode", ">"],
]);

/**
 * A word's bytes as text, to compare with operators and numbers, which are
 * ASCII: "latin1" decodes as windows-1252, which maps no other byte to ASCII.
 */
const LATIN1 = new TextDecoder("latin1");

/** Where the run of regular bytes from `at` ends. */
function regularEnd(bytes, at) {
  let end = at;
  while (
    end < bytes.length &&
    !WHITE.has(bytes[end]) &&
    !DELIMITERS.has(bytes[end])
  ) {
    end += 1;
  }
  return end;
}

/** Where the literal string opening at `at` ends, or -1. */
function literalEnd(bytes, at) {
  let depth = 0;
  for (let i = at; i < bytes.length; i += 1) {
    if (bytes[i] === code("\\")) {
      i += 1;
    } else if (bytes[i] === code("(")) {
      depth += 1;
    } else if (bytes[i] === code(")")) {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/** Where the hex string opening at `at` ends, or -1. */
function hexEnd(bytes, at) {
  for (let i = at + 1; i < bytes.length; i += 1) {
    if (bytes[i] === code(">")) {
      return i + 1;
    }
    if (!(HEX.has(bytes[i]) || WHITE.has(bytes[i]))) {
      return -1;
    }
  }
  return -1;
}

/** Where the comment at `at` ends: before its line break. */
function commentEnd(bytes, at) {
  let end = at;
  while (
    end < bytes.length &&
    bytes[end] !== code("\n") &&
    bytes[end] !== code("\r")
  ) {
    end += 1;
  }
  return end;
}

/**
 * Where the first `EI` from `at` ends that has white space, a delimiter, or
 * the end after it, and with `spaced`, white space before it. -1 when there
 * is none.
 */
function closeEnd(bytes, at, spaced) {
  for (let i = at; i + 1 < bytes.length; i += 1) {
    const after = bytes[i + 2];
    if (
      bytes[i] === code("E") &&
      bytes[i + 1] === code("I") &&
      (!spaced || WHITE.has(bytes[i - 1])) &&
      (after === undefined || WHITE.has(after) || DELIMITERS.has(after))
    ) {
      return i + 2;
    }
  }
  return -1;
}

/** A name token's text without its slash, or any other token's text. */
const tokenText = (bytes, { kind, start, end }) =>
  LATIN1.decode(bytes.subarray(kind === "name" ? start + 1 : start, end));

/**
 * An inline image's entries from its operands, key and value in turn: each
 * key's text, and its value's, or an array's first element's.
 */
function inlineEntries(bytes, operands) {
  const entries = new Map();
  for (let i = 0; i + 1 < operands.length; i += 2) {
    const value = operands[i + 1];
    const first =
      bytes[value.start] === code("[")
        ? nextToken(bytes, value.start + 1)
        : value;
    entries.set(tokenText(bytes, operands[i]), tokenText(bytes, first));
  }
  return entries;
}

/** An unfiltered inline image's length in bytes, or null when its entries do not give it. */
function rawLength(entries) {
  const value = (short, long) => entries.get(short) ?? entries.get(long);
  const number = (short, long) =>
    NUMBER.test(value(short, long) ?? "")
      ? Number(value(short, long))
      : Number.NaN;
  const mask = value("IM", "ImageMask") === "true";
  const bits = mask ? 1 : number("BPC", "BitsPerComponent");
  const samples = mask ? 1 : SAMPLES.get(value("CS", "ColorSpace"));
  const length =
    number("H", "Height") *
    Math.ceil((number("W", "Width") * bits * samples) / 8);
  return Number.isInteger(length) && length >= 0 ? length : null;
}

/**
 * Where an inline image's data from `at` ends when its entries say, as
 * MuPDF reads it: after its length, with no filter, or after the marker
 * ending an ASCII85 or ASCIIHex filter's data, the image's first filter.
 * Null when they do not say, and -1 when the data runs out first.
 */
function dataEnd(bytes, entries, at) {
  const filter = entries.get("F") ?? entries.get("Filter");
  if (filter === undefined) {
    const length = rawLength(entries);
    if (length === null) {
      return null;
    }
    return at + length <= bytes.length ? at + length : -1;
  }
  const marker = FILTER_ENDS.get(filter);
  if (!marker) {
    return null;
  }
  const found = bytes.indexOf(marker.charCodeAt(0), at);
  const end = found + marker.length;
  return found === -1 || end > bytes.length ? -1 : end;
}

/**
 * Where an inline image from `at`, its data, ends: after the first `EI`
 * past its data's end where `dataEnd` gives it, and otherwise after the
 * first `EI` with white space before it, as a reader that cannot decode
 * the data looks for it. -1 when there is none.
 */
function inlineEnd(bytes, entries, at) {
  const end = dataEnd(bytes, entries, at);
  if (end === -1) {
    return -1;
  }
  return end === null ? closeEnd(bytes, at, true) : closeEnd(bytes, end, false);
}

/**
 * The next token from `from`, white space and comments skipped: `{ kind,
 * start, end }`, `kind` one of "word", "name", "string", "open", "close",
 * or null at the end. `end` is -1 for a token that never ends, and `kind`
 * is "bad" for a byte no token starts with.
 */
function nextToken(bytes, from) {
  let at = from;
  while (at < bytes.length) {
    if (WHITE.has(bytes[at])) {
      at += 1;
    } else if (bytes[at] === code("%")) {
      at = commentEnd(bytes, at);
    } else {
      break;
    }
  }
  if (at === bytes.length) {
    return null;
  }
  const byte = bytes[at];
  const pair = bytes[at + 1] === byte;
  const token = (kind, end) => ({ end, kind, start: at });
  if (byte === code("(")) {
    return token("string", literalEnd(bytes, at));
  }
  if (byte === code("<")) {
    return pair ? token("open", at + 2) : token("string", hexEnd(bytes, at));
  }
  if (byte === code(">")) {
    return pair ? token("close", at + 2) : token("bad", at + 1);
  }
  if (byte === code("[")) {
    return token("open", at + 1);
  }
  if (byte === code("]")) {
    return token("close", at + 1);
  }
  if (byte === code("/")) {
    return token("name", regularEnd(bytes, at + 1));
  }
  if (DELIMITERS.has(byte)) {
    return token("bad", at + 1);
  }
  return token("word", regularEnd(bytes, at));
}

/** `parts`, byte arrays, joined into one. */
export function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** `bytes` with each edit `[start, end, text]`, in order, applied. */
function applyEdits(bytes, edits) {
  const parts = [];
  let at = 0;
  for (const [start, end, text] of edits) {
    parts.push(bytes.subarray(at, start), new TextEncoder().encode(text));
    at = end;
  }
  parts.push(bytes.subarray(at));
  return concatBytes(parts);
}

/**
 * Takes one operator, its word ending at `end`, into `state`: marked
 * content with properties adds its edit. Gives where the next token is
 * looked for: past an inline image's data after its `ID`, and otherwise
 * `end`; -1 for an operator that cannot stand where it does.
 */
function operate(bytes, word, end, state) {
  if (state.open.length > 0 || (state.inline && word !== "ID")) {
    return -1;
  }
  if (PLAIN.has(word)) {
    const [tag, properties] = state.operands.slice(-2);
    if (
      tag?.kind !== "name" ||
      !["name", "object"].includes(properties?.kind)
    ) {
      return -1;
    }
    state.edits.push([tag.end, end, PLAIN.get(word)]);
  } else if (word === "BI") {
    state.inline = true;
    state.images += 1;
  } else if (word === "ID") {
    if (!(state.inline && WHITE.has(bytes[end]))) {
      return -1;
    }
    state.inline = false;
    return inlineEnd(bytes, inlineEntries(bytes, state.operands), end + 1);
  }
  return end;
}

/**
 * Takes one token into `state`: an array or dictionary opens or closes, an
 * operand waits for its operator, and an operator acts. Gives where the next
 * token starts to be looked for, or -1 when the stream does not parse.
 */
function take(bytes, token, state) {
  if (token.end === -1 || token.kind === "bad") {
    return -1;
  }
  if (token.kind === "open") {
    state.open.push(token);
    return token.end;
  }
  let operand = token;
  if (token.kind === "close") {
    const opener = state.open.pop();
    if (CLOSES.get(bytes[opener?.start]) !== bytes[token.start]) {
      return -1;
    }
    operand = { end: token.end, kind: "object", start: opener.start };
  } else if (token.kind === "word") {
    const word = LATIN1.decode(bytes.subarray(token.start, token.end));
    if (!(NUMBER.test(word) || VALUES.has(word))) {
      const next = operate(bytes, word, token.end, state);
      state.operands.length = 0;
      return next;
    }
  }
  if (state.open.length === 0) {
    state.operands.push(operand);
  }
  return token.end;
}

/**
 * The content stream `bytes` with every `tag properties BDC` written
 * `tag BMC` and every `tag properties DP` written `tag MP`: the same bytes
 * when it has neither, and null when it does not parse (an unended string,
 * array, dictionary, or inline image; a stray delimiter; an operator inside
 * an array, a dictionary, or an inline image's entries; marked content
 * without a tag and properties). Every other byte is kept as it was.
 *
 * A stream with an inline image is null too when a word `BDC` or `DP`
 * stays outside the operators read here: a reader that ends an image
 * elsewhere reads its data, or a string or comment after it, as
 * operators, and no reader finds marked content with properties in a
 * stream that has no such word left.
 */
export function plainMarks(bytes) {
  const state = {
    edits: [],
    images: 0,
    inline: false,
    open: [],
    operands: [],
  };
  let at = 0;
  for (let token = nextToken(bytes, 0); token; token = nextToken(bytes, at)) {
    at = take(bytes, token, state);
    if (at === -1) {
      return null;
    }
  }
  if (state.open.length > 0 || state.inline) {
    return null;
  }
  const plain =
    state.edits.length === 0 ? bytes : applyEdits(bytes, state.edits);
  return state.images > 0 && mayHoldMarks(plain) ? null : plain;
}

/** Whether `bytes` holds one of `words` standing alone, not written as a name. */
function holdsWord(bytes, words) {
  let at = 0;
  while (at < bytes.length) {
    const end = regularEnd(bytes, at);
    if (
      end > at &&
      bytes[at - 1] !== code("/") &&
      words.has(LATIN1.decode(bytes.subarray(at, end)))
    ) {
      return true;
    }
    at = Math.max(end, at + 1);
  }
  return false;
}

/**
 * Whether `bytes`, a content stream, may hold marked content with
 * properties: a word `BDC` or `DP` standing alone.
 */
export const mayHoldMarks = (bytes) => holdsWord(bytes, PLAIN);

/** The operators that show text. */
const SHOW_TEXT = new Set(["'", '"', "TJ", "Tj"]);

/** Whether `bytes`, a content stream, may show text: one of its operators standing alone. */
export const mayShowText = (bytes) => holdsWord(bytes, SHOW_TEXT);
