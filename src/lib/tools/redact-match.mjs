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

/** Whether a word is a roster word as written, no typo: "name" or null. */
function exactKind(word, sourceFirst, terms) {
  if (terms.exact.has(word)) {
    return "name";
  }
  if (
    terms.capitalized.has(word) &&
    sourceFirst !== sourceFirst.toLowerCase()
  ) {
    return "name";
  }
  return null;
}

/** How a word matches the roster: "name", "typo", or null. */
function wordKind(word, sourceFirst, terms, dictionary) {
  return (
    exactKind(word, sourceFirst, terms) ??
    (isTypo(word, terms, dictionary) ? "typo" : null)
  );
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

/** How far a step between cells may stray from the run's median, as a share of it. */
const PITCH_SLACK = 0.1;
/**
 * The least step between cells' centers, for boxes as wide as each
 * character's advance, as a page's text and pdf.js give them, in widths of
 * the run's median cell: one space between single characters of text
 * steps 1.45 to 1.6 widths in proportional fonts and exactly 2 in
 * monospace ones, and the cells of the comb fields measured step 2.1
 * widths or more.
 */
const CELL_STEP = 2.05;
/**
 * The least step between cells' centers, for boxes around each
 * character's ink, as OCR gives them, in the larger side of the run's
 * median cell: OCR's boxes are narrower than a character's advance by
 * amounts that vary with the glyph, so widths cannot tell spaced text from
 * a comb. Spaced letters of proportional fonts step 1.46 to 1.51 of it,
 * and a comb's 20 pt cells holding 12 pt digits 2.29. Monospace text a
 * space apart steps 1.92 to 2.49, as a comb's cells would: a scan holds
 * nothing that tells the two apart.
 */
const INK_STEP = 2;
const TOKEN = /\S+/gu;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[half]
    : (sorted[half - 1] + sorted[half]) / 2;
};
const spread = (values) => Math.max(...values) - Math.min(...values);
const middle = ([x0, , x1]) => (x0 + x1) / 2;

/** Whether boxes `a` and `b` share half the smaller one's height: one line. */
const level = (a, b) =>
  Math.min(a[3], b[3]) - Math.max(a[1], b[1]) >=
  Math.min(a[3] - a[1], b[3] - b[1]) / 2;

/**
 * Whether `cells`, single characters left to right on one line, sit at a
 * comb field's even pitch: their centers step evenly, each step within
 * PITCH_SLACK of the median. With `ink` boxes, OCR's, the step is INK_STEP
 * times the median cell's larger side or more. Otherwise either the step
 * is CELL_STEP widths of the median cell or more, or, for three cells or
 * more, the gaps between them vary twice as much as the steps and by a
 * tenth of a step, as glyphs of different widths centered in equal cells
 * leave them. Text a space apart keeps its gaps even instead, so its
 * centers step with the widths; ink boxes' gaps vary with the glyphs.
 */
function evenPitch(cells, ink) {
  const steps = cells
    .slice(1)
    .map((cell, i) => middle(cell.box) - middle(cells[i].box));
  const step = median(steps);
  if (steps.some((s) => Math.abs(s - step) > PITCH_SLACK * step)) {
    return false;
  }
  if (ink) {
    const sides = cells.map(({ box }) =>
      Math.max(box[2] - box[0], box[3] - box[1])
    );
    return step >= INK_STEP * median(sides);
  }
  if (step >= CELL_STEP * median(cells.map(({ box }) => box[2] - box[0]))) {
    return true;
  }
  const gaps = cells.slice(1).map((cell, i) => cell.box[0] - cells[i].box[2]);
  return (
    cells.length >= 3 &&
    spread(gaps) >= PITCH_SLACK * step &&
    spread(gaps) >= 2 * spread(steps)
  );
}

/** The box holding the boxes `boxOf` gives units `from` to `to` of, or null. */
function unitsBox(boxOf, from, to) {
  let box = null;
  for (let i = from; i < to; i += 1) {
    const unit = boxOf(i);
    if (unit) {
      box = box
        ? [
            Math.min(box[0], unit[0]),
            Math.min(box[1], unit[1]),
            Math.max(box[2], unit[2]),
            Math.max(box[3], unit[3]),
          ]
        : unit;
    }
  }
  return box;
}

/**
 * The run `cell` goes on: `run` with it, when it sits level with the last
 * cell, to its right, at the run's step; else a new run, from the last
 * cell when only the step breaks, `close` taking the old one.
 */
function extended(run, cell, close) {
  const last = run.at(-1);
  if (!last) {
    return [cell];
  }
  if (!(level(last.box, cell.box) && middle(cell.box) > middle(last.box))) {
    close(run);
    return [cell];
  }
  if (run.length >= 2) {
    const step = middle(run[1].box) - middle(run[0].box);
    const next = middle(cell.box) - middle(last.box);
    if (Math.abs(next - step) > PITCH_SLACK * step) {
      close(run);
      return [last, cell];
    }
  }
  run.push(cell);
  return run;
}

/**
 * The runs of single characters in folded text `folded`, each a word of its
 * own at a comb field's even pitch (`evenPitch`), as `{ from, to, cells }`
 * in `folded`'s offsets, `cells` holding each one's character and its first
 * source character. `boxOf(i)` is the box of `text`'s unit `i`, or null,
 * and `ink` says the boxes are OCR's (`evenPitch`). A run follows the
 * boxes, not the lines: a reader may put each cell on a line of its own.
 */
function cellRuns(text, folded, starts, ends, { boxOf, ink }) {
  const runs = [];
  const close = (done) => {
    if (done.length >= 2 && evenPitch(done, ink)) {
      runs.push(done);
    }
  };
  let run = [];
  for (const m of folded.matchAll(TOKEN)) {
    const from = m.index;
    const to = from + m[0].length;
    const box =
      [...m[0]].length === 1
        ? unitsBox(boxOf, starts[from], ends[to - 1])
        : null;
    if (box) {
      const cell = { box, char: m[0], from, source: text[starts[from]], to };
      run = extended(run, cell, close);
    } else {
      close(run);
      run = [];
    }
  }
  close(run);
  return runs.map((cells) => ({
    cells,
    from: cells[0].from,
    to: cells.at(-1).to,
  }));
}

/**
 * The hits of runs of single characters at a comb field's pitch
 * (`cellRuns`), each read as one word: a run whose characters, joined,
 * hold an email, an ID, or a phone number, a roster ID or login, or a
 * roster word matched exactly, with no typo, is one hit over every cell.
 */
function cellHits(text, folded, starts, ends, layout, terms, add) {
  for (const { cells, from, to } of cellRuns(
    text,
    folded,
    starts,
    ends,
    layout
  )) {
    const word = cells.map(({ char }) => char).join("");
    const kinds = [];
    shapeHits(word, terms, (_from, _to, kind) => kinds.push(kind));
    const firsts = cells.flatMap(({ char, source }) =>
      new Array(char.length).fill(source)
    );
    for (const m of word.matchAll(WORD)) {
      const kind = exactKind(m[0], firsts[m.index], terms);
      if (kind) {
        kinds.push(kind);
      }
    }
    if (kinds.length > 0) {
      add(from, to, kinds[0], word);
    }
  }
}

/**
 * Every place in `text` that names a student or looks like personal data,
 * as `{ start, end, kind, word }` in `text`'s own offsets, sorted. `terms` is
 * `buildTerms`'s result; `dictionary` a Set of lowercase English words that
 * a typo match must not be. `layout`, when the reader knows where its text
 * lies, is `{ boxOf, ink }`: `boxOf(i)` gives the box of `text`'s unit `i`
 * or null, in any one coordinate space, and `ink` is true when the boxes
 * are OCR's, around each character's ink, rather than its advance. It
 * lets a comb field's cells, one character a word, match as one word
 * (`cellHits`). A match inside another match is dropped.
 */
export function findMatches(text, terms, dictionary, layout = null) {
  const { folded, starts, ends } = foldText(text);
  const hits = [];
  const add = (from, to, kind, word = folded.slice(from, to)) => {
    if (to > from) {
      hits.push({ end: ends[to - 1], kind, start: starts[from], word });
    }
  };
  shapeHits(folded, terms, add);
  wordHits(text, folded, starts, terms, dictionary, add);
  if (layout) {
    cellHits(text, folded, starts, ends, layout, terms, add);
  }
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
