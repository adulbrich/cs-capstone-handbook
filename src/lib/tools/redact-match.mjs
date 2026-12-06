// What the PDF redaction tool removes (#738): roster words, their typos,
// and anything shaped like an email, an ID, or a US phone number. Pure
// functions: no DOM, no I/O, so node --test covers them and the browser runs
// the same code on text from the PDF and from OCR.

/** Ligature codes a TeX font without a Unicode map leaves in extracted text. */
const LIGATURES = {
  "\u000e": "ffi",
  "\u000f": "ffl",
  "\u001b": "ff",
  "\u001c": "fi",
  "\u001d": "fl",
  "\u001e": "ffi",
  "\u001f": "ffl",
};

/** Characters that only shape the text: dropped before matching. */
const INVISIBLE = /^[­​-‍⁠﻿]$/u;
const APOSTROPHE = /^[‘’ʼ′]$/u;
const HYPHEN = /^[‐‑]$/u;
const MARKS = /\p{M}/gu;

/**
 * Text with case and accents folded, as matching compares words: what the
 * dictionary and the raw file scan fold with too.
 */
export const plainFold = (text) =>
  text.normalize("NFKD").replace(MARKS, "").toLowerCase();

/** One character as matching sees it. */
function foldChar(char) {
  if (LIGATURES[char]) {
    return LIGATURES[char];
  }
  if (INVISIBLE.test(char)) {
    return "";
  }
  if (APOSTROPHE.test(char)) {
    return "'";
  }
  if (HYPHEN.test(char)) {
    return "-";
  }
  return plainFold(char);
}

/**
 * The text lowercased, accents and ligatures folded, invisible characters
 * dropped: `folded`, plus for each of its units the source range it came
 * from (`starts[i]` to `ends[i]`), so a match maps back to the source.
 */
export function foldText(text) {
  let folded = "";
  const starts = [];
  const ends = [];
  let index = 0;
  for (const char of text) {
    const out = foldChar(char);
    starts.push(...new Array(out.length).fill(index));
    ends.push(...new Array(out.length).fill(index + char.length));
    folded += out;
    index += char.length;
  }
  return { ends, folded, starts };
}

/**
 * Whether `a` is within `max` edits of `b`: insertions, deletions,
 * substitutions, and swaps of two neighbors (optimal string alignment).
 */
export function editDistanceAtMost(a, b, max) {
  if (Math.abs(a.length - b.length) > max) {
    return false;
  }
  let before = null;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
      if (
        before &&
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        value = Math.min(value, before[j - 2] + 1);
      }
      current.push(value);
      best = Math.min(best, value);
    }
    if (best > max) {
      return false;
    }
    before = previous;
    previous = current;
  }
  return previous[b.length] <= max;
}

/** The edits a typo of `word` may have: 2 for 8 letters or more, else 1. */
export const typoEdits = (word) => (word.length >= 8 ? 2 : 1);

/** The shortest roster word typo matching considers. */
export const TYPO_MIN = 4;

/** The shortest word in the text typo matching considers: "Jon" for John. */
const TYPO_WORD_MIN = 3;

/** Any email address, on the roster or not. */
export const EMAIL =
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const ID =
  /(?<![\p{L}\p{N}])(?:\d{3}[- ]\d{3}[- ]\d{3}|\d{6,})(?![\p{L}\p{N}])/gu;
const PHONE =
  /(?<![\p{L}\p{N}+])(?:\+?1[-. ]?)?(?:\(\d{3}\) ?|\d{3}[-. ])\d{3}[-. ]\d{4}(?![\p{L}\p{N}])/gu;
const WORD = /[\p{L}\p{N}]+/gu;
const LETTER_RUN = /\p{L}+/gu;
const HAS_LETTER = /\p{L}/u;
/** The digits OCR reads in place of a letter, and the letter each stands for. */
const OCR_LETTERS = { 0: "o", 1: "l", 5: "s" };
const OCR_DIGIT = /[015]/gu;
const LETTERS = /^\p{L}+$/u;
const DIGITS = /^\d+$/u;
const LINE_END_HYPHEN = /^-[^\S\n]*\n\s*$/u;

/** Per term set, whether a word is a typo of a roster word. */
const typoCache = new WeakMap();

function isTypo(word, terms, dictionary) {
  if (
    word.length < TYPO_WORD_MIN ||
    !LETTERS.test(word) ||
    dictionary.has(word) ||
    terms.exact.has(word) ||
    terms.keep?.has(word)
  ) {
    return false;
  }
  let cache = typoCache.get(terms);
  if (!cache) {
    cache = new Map();
    typoCache.set(terms, cache);
  }
  if (!cache.has(word)) {
    cache.set(
      word,
      terms.typo.some((term) => editDistanceAtMost(word, term, typoEdits(term)))
    );
  }
  return cache.get(word);
}

/** How a word matches the roster: "name", "typo", or null. */
function wordKind(word, sourceFirst, terms, dictionary) {
  if (terms.exact.has(word)) {
    return "name";
  }
  if (
    terms.capitalized.has(word) &&
    sourceFirst !== sourceFirst.toLowerCase()
  ) {
    return "name";
  }
  return isTypo(word, terms, dictionary) ? "typo" : null;
}

const DIGIT = /\d/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
/** A login word matching sees only in pieces: letters or digits both sides of a separator. */
const SEPARATED = /[\p{L}\p{N}][^\p{L}\p{N}]+[\p{L}\p{N}]/u;

/**
 * Every index where `needle` occurs in `haystack` with no character beside
 * it that `inside` matches: no digit beside an ID, no letter or digit
 * beside a login.
 */
function bounded(haystack, needle, inside) {
  const found = [];
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    const before = haystack[at - 1] ?? "";
    const after = haystack[at + needle.length] ?? "";
    if (!(inside.test(before) || inside.test(after))) {
      found.push(at);
    }
    at = haystack.indexOf(needle, at + 1);
  }
  return found;
}

/**
 * Where folded text `folded` holds a roster login, local part, or number
 * line written whole, separators and all ("li-wu"), as `{ at, literal }`:
 * word matching sees such a term only in pieces. A literal with no
 * separator is left to word matching and its rules.
 */
export function literalHits(folded, terms) {
  const hits = [];
  for (const literal of terms.literals ?? []) {
    if (SEPARATED.test(literal)) {
      for (const at of bounded(folded, literal, WORD_CHAR)) {
        hits.push({ at, literal });
      }
    }
  }
  return hits;
}

/**
 * The hits of the email, ID, and phone patterns, of the roster IDs and
 * number lines, and of the roster logins and local parts written whole,
 * separators and all ("li-wu"), which word matching sees only in pieces.
 */
function shapeHits(folded, terms, add) {
  for (const [pattern, kind] of [
    [EMAIL, "email"],
    [ID, "id"],
    [PHONE, "phone"],
  ]) {
    for (const m of folded.matchAll(pattern)) {
      add(m.index, m.index + m[0].length, kind);
    }
  }
  for (const id of [...terms.ids, ...(terms.numbers ?? [])]) {
    if (DIGITS.test(id)) {
      for (const at of bounded(folded, id, DIGIT)) {
        add(at, at + id.length, "id");
      }
    }
  }
  for (const { at, literal } of literalHits(folded, terms)) {
    add(at, at + literal.length, "login");
  }
}

/**
 * Word `word` with each digit OCR reads in place of a letter put back (0 for
 * o, 1 for l, 5 for s), or null when it holds no letter or another digit:
 * a number alone is never a name.
 */
function asLetters(word) {
  if (!HAS_LETTER.test(word)) {
    return null;
  }
  const mapped = word.replace(OCR_DIGIT, (digit) => OCR_LETTERS[digit]);
  return LETTERS.test(mapped) ? mapped : null;
}

/**
 * The hits in word match `m`, which holds digits: each letter run, for a
 * name against a digit as a footnote mark leaves it ("1Jo"), and the whole
 * word read with OCR's digits as letters ("Ma1ia"). Where both hit, the
 * whole word is the wider match and the one kept.
 */
function digitWordHits(text, starts, m, terms, dictionary, add) {
  for (const part of m[0].matchAll(LETTER_RUN)) {
    const at = m.index + part.index;
    const kind = wordKind(part[0], text[starts[at]] ?? "", terms, dictionary);
    if (kind) {
      add(at, at + part[0].length, kind);
    }
  }
  const mapped = asLetters(m[0]);
  const kind =
    mapped && wordKind(mapped, text[starts[m.index]] ?? "", terms, dictionary);
  if (kind) {
    add(m.index, m.index + m[0].length, kind);
  }
}

/** The hits of roster words and their typos, whole or split at a line end. */
function wordHits(text, folded, starts, terms, dictionary, add) {
  const words = [...folded.matchAll(WORD)];
  for (const [i, m] of words.entries()) {
    const from = m.index;
    const to = from + m[0].length;
    const first = text[starts[from]] ?? "";
    const kind = wordKind(m[0], first, terms, dictionary);
    if (kind) {
      add(from, to, kind);
      continue;
    }
    if (!LETTERS.test(m[0])) {
      digitWordHits(text, starts, m, terms, dictionary, add);
    }
    // A word broken by a hyphen at the end of a line: "Staf-" then "ford".
    const next = words[i + 1];
    if (next && LINE_END_HYPHEN.test(folded.slice(to, next.index))) {
      const joined = wordKind(m[0] + next[0], first, terms, dictionary);
      if (joined && !wordKind(next[0], "", terms, dictionary)) {
        add(from, next.index + next[0].length, joined);
      }
    }
  }
}

/**
 * Every place in `text` that names a student or looks like personal data,
 * as `{ start, end, kind, word }` in `text`'s own offsets, sorted. `terms` is
 * `buildTerms`'s result; `dictionary` a Set of lowercase English words that
 * a typo match must not be. A match inside another match is dropped.
 */
export function findMatches(text, terms, dictionary) {
  const { folded, starts, ends } = foldText(text);
  const hits = [];
  const add = (from, to, kind) => {
    if (to > from) {
      hits.push({
        end: ends[to - 1],
        kind,
        start: starts[from],
        word: folded.slice(from, to),
      });
    }
  };
  shapeHits(folded, terms, add);
  wordHits(text, folded, starts, terms, dictionary, add);
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  // Sorted by start, a hit lies inside an earlier one exactly when it ends
  // no later than the furthest end so far.
  const kept = [];
  let furthest = -1;
  for (const hit of hits) {
    if (hit.end > furthest) {
      kept.push(hit);
      furthest = hit.end;
    }
  }
  return kept;
}

const SPACE = /\s/u;

/** `text` with its spaces and every unit inside `matches` left out. */
export function unmatchedText(text, matches) {
  const matched = new Uint8Array(text.length);
  for (const { start, end } of matches) {
    matched.fill(1, start, end);
  }
  let kept = "";
  for (let i = 0; i < text.length; i += 1) {
    if (!(matched[i] || SPACE.test(text[i]))) {
      kept += text[i];
    }
  }
  return kept;
}

/**
 * Whether `text`, read from a page after its redaction, holds nothing but
 * `kept`, the page's `unmatchedText` from before: its units but spaces
 * must appear in `kept` in the same order. A redaction only removes, at
 * times a match's neighbours too, so a piece of a match left behind breaks
 * the order unless removed neighbours spell that same piece. Where a glyph
 * sits is no test: MuPDF moves the glyphs after a string's removed tail.
 */
export function holdsOnly(text, kept) {
  let at = 0;
  for (const char of text) {
    if (!SPACE.test(char)) {
      at = kept.indexOf(char, at) + 1;
      if (at === 0) {
        return false;
      }
    }
  }
  return true;
}
