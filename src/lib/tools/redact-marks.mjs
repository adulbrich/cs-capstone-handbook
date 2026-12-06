// Marked content without its properties, for the PDF redaction tool (#738):
// a content stream's `BDC` and `DP` carry a property list, where alternate
// text, actual text, and expansions sit, and no reader shows it as page
// text. Each becomes its plain form, `BMC` or `MP`, with the tag kept. Pure
// functions on bytes: a content stream's strings are bytes in any encoding,
// so it is never decoded to text.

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
 * Where an inline image's data from `at` ends: after the first `EI` with
 * white space before it and white space, a delimiter, or the end after it.
 * The data's own length is unknown without decoding it, so this is how
 * readers find it too. -1 when there is none.
 */
function inlineEnd(bytes, at) {
  for (let i = at; i + 1 < bytes.length; i += 1) {
    const after = bytes[i + 2];
    if (
      bytes[i] === code("E") &&
      bytes[i + 1] === code("I") &&
      WHITE.has(bytes[i - 1]) &&
      (after === undefined || WHITE.has(after) || DELIMITERS.has(after))
    ) {
      return i + 2;
    }
  }
  return -1;
}

/**
 * The next token from `at`, white space and comments skipped: `{ kind,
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

/** `bytes` with each edit `[start, end, text]`, in order, applied. */
function applyEdits(bytes, edits) {
  const parts = [];
  let at = 0;
  for (const [start, end, text] of edits) {
    parts.push(bytes.subarray(at, start), new TextEncoder().encode(text));
    at = end;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * What one operator does to the stream: an edit for marked content with
 * properties, where the bytes after an inline image's `ID` end, or -1 for
 * an operator that cannot stand where it does.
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
  } else if (word === "ID") {
    if (!(state.inline && WHITE.has(bytes[end]))) {
      return -1;
    }
    state.inline = false;
    return inlineEnd(bytes, end + 1);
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
 */
export function plainMarks(bytes) {
  const state = { edits: [], inline: false, open: [], operands: [] };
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
  return state.edits.length === 0 ? bytes : applyEdits(bytes, state.edits);
}
