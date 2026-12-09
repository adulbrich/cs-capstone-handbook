import assert from "node:assert/strict";
import { test } from "node:test";
import {
  editDistanceAtMost,
  findMatches,
  foldText,
  holdsOnly,
  unmatchedText,
} from "./redact-match.mjs";

// Invented people only.
const terms = {
  capitalized: new Set(["an"]),
  exact: new Set([
    "ottoline",
    "quillfeather",
    "quillfeo",
    "will",
    "marsh",
    "jose",
    "nunez",
    "aurelio",
    "griffin",
    "stafford",
    "brien",
    "obrien",
  ]),
  ids: new Set(["934000123", "7654321"]),
  typo: [
    "ottoline",
    "quillfeather",
    "quillfeo",
    "will",
    "marsh",
    "griffin",
    "stafford",
    "aurelio",
    "nunez",
    "brien",
    "obrien",
  ],
};
const dictionary = new Set(["ward", "word", "the", "and", "staff", "linear"]);

/** The matched source text of each match, in order. */
const found = (text) =>
  findMatches(text, terms, dictionary).map((m) => text.slice(m.start, m.end));
const kinds = (text) => findMatches(text, terms, dictionary).map((m) => m.kind);

test("foldText lowercases, drops accents, and maps back to the source", () => {
  const { folded, starts, ends } = foldText("José Ñ");
  assert.equal(folded, "jose n");
  assert.equal(starts[3], 3);
  assert.equal(ends[3], 4);
  assert.equal(starts.length, folded.length);
});

test("foldText expands Unicode and TeX ligature codes", () => {
  assert.equal(foldText("Gri\u001en Sta\u001bord").folded, "griffin stafford");
  assert.equal(foldText("Gri\u000en").folded, "griffin");
  assert.equal(foldText("Staﬀord").folded, "stafford");
});

test("foldText removes soft hyphens and zero-width characters", () => {
  assert.equal(
    foldText("Staf­ford Qui​llfeather").folded,
    "stafford quillfeather"
  );
});

test("editDistanceAtMost counts a transposition as one edit", () => {
  assert.equal(editDistanceAtMost("smtih", "smith", 1), true);
  assert.equal(editDistanceAtMost("quilfeather", "quillfeather", 1), true);
  assert.equal(editDistanceAtMost("quilfethr", "quillfeather", 2), false);
  assert.equal(editDistanceAtMost("ward", "word", 0), false);
});

test("a roster word matches whole, in any case, with a possessive", () => {
  assert.deepEqual(found("By OTTOLINE and ottoline; Stafford's fix."), [
    "OTTOLINE",
    "ottoline",
    "Stafford",
  ]);
});

test("a roster word inside a longer word does not match", () => {
  assert.deepEqual(found("Willow marshes"), []);
});

test("a long roster word with a suffix matches as a typo", () => {
  assert.deepEqual(found("the Ottolines"), ["Ottolines"]);
});

test("an exact roster word matches even when it is an English word", () => {
  assert.deepEqual(found("We will ship the marsh sensor."), ["will", "marsh"]);
});

test("accents and ligatures fold before matching, and the match spans the source", () => {
  assert.deepEqual(found("Ask José Núñez-Aurelio and Gri\u001en."), [
    "José",
    "Núñez",
    "Aurelio",
    "Gri\u001en",
  ]);
});

test("a name split by a line-end hyphen matches across the break", () => {
  assert.deepEqual(found("written by Staf-\nford today"), ["Staf-\nford"]);
});

test("a typo of a roster word matches unless it is an English word", () => {
  assert.deepEqual(found("Quilfeather and Grifin reviewed it"), [
    "Quilfeather",
    "Grifin",
  ]);
  assert.deepEqual(kinds("Quilfeather"), ["typo"]);
  // "staff" is one deletion from no roster word; "ward" is a word.
  assert.deepEqual(found("The ward staff"), []);
});

test("a three-letter word is typo-matched only against a four-letter name", () => {
  // "Wil" is one edit from "will"; "Mar" is two from "marsh", "Wi" too short.
  assert.deepEqual(found("Wil and Mar and Wi"), ["Wil"]);
  assert.deepEqual(kinds("Wil"), ["typo"]);
});

test("a login with a separator in it matches whole, bounded", () => {
  const login = {
    capitalized: new Set(["li", "wu"]),
    exact: new Set(),
    ids: new Set(),
    literals: new Set(["li-wu", "li-wu@oregonstate.edu"]),
    typo: [],
  };
  const hits = findMatches("ask li-wu or Li-Wu, not li-wuz", login, dictionary);
  assert.deepEqual(
    hits.map((m) => m.word),
    ["li-wu", "li-wu"]
  );
  assert.deepEqual(
    hits.map((m) => m.kind),
    ["login", "login"]
  );
});

test("a two-letter name matches only when capitalized", () => {
  assert.deepEqual(found("An said an apple."), ["An"]);
});

test("an apostrophe inside a name matches the name with or without it", () => {
  assert.deepEqual(found("O'Brien and OBrien"), ["Brien", "OBrien"]);
});

test("any email address matches, on the roster or not", () => {
  assert.deepEqual(
    found("Mail quillfeo@oregonstate.edu or a.b-c@example.co.uk."),
    ["quillfeo@oregonstate.edu", "a.b-c@example.co.uk"]
  );
  assert.deepEqual(kinds("x quillfeo@oregonstate.edu"), ["email"]);
});

test("ID-shaped numbers match: six or more digits and 3-3-3 groups", () => {
  assert.deepEqual(found("IDs 934 001 234, 934-005-678, 123456 and 12345."), [
    "934 001 234",
    "934-005-678",
    "123456",
  ]);
});

test("a roster ID matches even when glued to letters", () => {
  assert.deepEqual(found("user934000123x and v7654321"), [
    "934000123",
    "7654321",
  ]);
});

test("a digit run inside a hash is not ID-shaped", () => {
  assert.deepEqual(found("commit a3f5e9c1234567b"), []);
});

test("US phone numbers match", () => {
  assert.deepEqual(
    found("Call 541-555-0199, (541) 555-0199, or +1 541.555.0199."),
    ["541-555-0199", "(541) 555-0199", "+1 541.555.0199"]
  );
});

test("single letters and team words never match", () => {
  assert.deepEqual(found("Plan A for Team Lantern"), []);
});

test("a name against a digit matches, as a footnote mark leaves it", () => {
  // A 0, 1, or 5 could be a letter OCR misread, so it goes with the name.
  assert.deepEqual(found("1Ottoline wrote it, ref2Griffin read it, An3 an3"), [
    "1Ottoline",
    "Griffin",
    "An",
  ]);
});

test("a name with a digit OCR read for a letter matches, a number never", () => {
  assert.deepEqual(found("Ott0line, Gr1ffin, 5tafford, and W1ll met"), [
    "Ott0line",
    "Gr1ffin",
    "5tafford",
    "W1ll",
  ]);
  const lola = {
    capitalized: new Set(),
    exact: new Set(["lola"]),
    ids: new Set(),
    typo: ["lola"],
  };
  assert.deepEqual(
    findMatches("room 1015, 1o1a, L0la", lola, dictionary).map((m) => m.word),
    ["1o1a", "l0la"]
  );
});

test("unmatchedText leaves out spaces and every unit a match covers", () => {
  const text = "By Ottoline, on\nthe parser";
  assert.equal(unmatchedText(text, [{ end: 11, start: 3 }]), "By,ontheparser");
});

test("holdsOnly lets a redaction remove, never keep a piece of a match", () => {
  const kept = unmatchedText("By Ottoline, on the parser", [
    { end: 11, start: 3 },
  ]);
  assert.equal(holdsOnly("By , on the parser", kept), true);
  // A neighbour removed with the name, and spaces read again differently.
  assert.equal(holdsOnly("By on\nthe  parser", kept), true);
  // The band missed the name's ends.
  assert.equal(holdsOnly("By Ot e, on the parser", kept), false);
  assert.equal(holdsOnly("By , on the parser line", kept), false);
});

/**
 * One line of single characters: `chars` with a space between, each
 * character's box `widths[i]` across and 12 high, centered at `centers[i]`,
 * and `boxOf` giving each unit's box, a space's null.
 */
function cells(chars, centers, widths, top = () => 0) {
  const text = [...chars].join(" ");
  const boxes = [];
  [...chars].forEach((_, i) => {
    const half = widths[i] / 2;
    boxes.push([centers[i] - half, top(i), centers[i] + half, top(i) + 12]);
    boxes.push(null);
  });
  return { boxOf: (i) => boxes[i] ?? null, text };
}

const stepping = (n, step, from = 0) =>
  Array.from({ length: n }, (_, i) => from + i * step);

const joined = ({ text, boxOf }, ink = false) =>
  findMatches(text, terms, dictionary, { boxOf, ink }).map(
    ({ end, kind, start, word }) => [
      kind,
      word,
      text.slice(start, end) === text,
    ]
  );

test("findMatches reads single characters a comb's cells apart as one word, matched whole", () => {
  // Cells three digit widths apart, as 20 pt cells hold 12 pt digits.
  const id = cells("934000123", stepping(9, 20), new Array(9).fill(6.67));
  assert.deepEqual(joined(id), [["id", "934000123", true]]);
  // Glyphs of different widths centered in 11 pt cells: their centers step
  // evenly, under twice the median width, while the gaps between them do not.
  const name = cells("Marsh", stepping(5, 11), [10, 6.67, 4, 6, 6.67]);
  assert.deepEqual(joined(name), [["name", "marsh", true]]);
  const login = "quillfeo@ex.edu";
  const email = cells(login, stepping(login.length, 18), new Array(15).fill(6));
  assert.deepEqual(joined(email), [["email", login, true]]);
  // Joined, the run is matched exactly: a typo is not.
  const typo = cells("Ottolime", stepping(8, 20), new Array(8).fill(6));
  assert.deepEqual(joined(typo), []);
});

test("findMatches reads a comb's cells across one or two empty cells as the value's spaces, and keeps runs three empty cells apart", () => {
  // Cell `i` of a comb of 20 pt cells, its character 6.67 across.
  const at = (slots) => slots.map((slot) => slot * 20);
  const id = cells(
    "934000123",
    at([0, 1, 2, 4, 5, 6, 8, 9, 10]),
    new Array(9).fill(6.67)
  );
  assert.deepEqual(joined(id), [["id", "934 000 123", true]]);
  const phone = cells(
    "5417371234",
    at([0, 1, 2, 4, 5, 6, 8, 9, 10, 11]),
    new Array(10).fill(6.67)
  );
  assert.deepEqual(joined(phone), [["phone", "541 737 1234", true]]);
  // A name and a letter after it, two empty cells apart, are one run; three
  // empty cells apart, the letter is a run of its own.
  const name = (gap) =>
    cells(
      "OttolineQ",
      at([0, 1, 2, 3, 4, 5, 6, 7, 8 + gap]),
      new Array(9).fill(6.67)
    );
  assert.deepEqual(joined(name(2)), [["name", "ottoline  q", true]]);
  // A lone character half or a third of a cell before the first sets no
  // pitch of its own: the comb's cells still join.
  for (const before of [10, 6.67]) {
    const label = cells(
      "#934000123",
      [-before, ...at([0, 1, 2, 3, 4, 5, 6, 7, 8])],
      [3, ...new Array(9).fill(6.67)]
    );
    assert.deepEqual(
      findMatches(label.text, terms, dictionary, { boxOf: label.boxOf }).map(
        ({ kind, word }) => [kind, word]
      ),
      [["id", "934000123"]]
    );
  }
  const apart = name(3);
  assert.deepEqual(
    findMatches(apart.text, terms, dictionary, { boxOf: apart.boxOf }).map(
      ({ end, start }) => apart.text.slice(start, end)
    ),
    ["O t t o l i n e"]
  );
});

test("findMatches keeps single characters of ordinary text apart: one space between, out of line, or with no boxes", () => {
  // Digits a space apart step 1.5 widths, and would join to an ID.
  const digits = cells("1234567", stepping(7, 10.01), new Array(7).fill(6.67));
  assert.deepEqual(joined(digits), []);
  // Letters a space apart keep the gaps even, so their centers step unevenly.
  const widths = [10, 6.67, 4, 6, 6.67];
  const centers = [5];
  for (let i = 1; i < 5; i += 1) {
    centers.push(centers[i - 1] + (widths[i - 1] + widths[i]) / 2 + 3.34);
  }
  assert.deepEqual(joined(cells("Marsh", centers, widths)), []);
  // A column of digits, one a line, is not a run.
  const column = cells(
    "934000123",
    stepping(9, 20),
    new Array(9).fill(6.67),
    (i) => i * 14
  );
  assert.deepEqual(joined(column), []);
  // Monospace digits a space apart step exactly two widths.
  const mono = cells("934000123", stepping(9, 14.4), new Array(9).fill(7.2));
  assert.deepEqual(joined(mono), []);
  const spaced = cells("934000123", stepping(9, 20), new Array(9).fill(6.67));
  assert.deepEqual(findMatches(spaced.text, terms, dictionary), []);
});

test("findMatches reads OCR's boxes, around each character's ink, by their larger side: spaced letters stay apart, a comb's digits join", () => {
  // `layout` with every box `high` tall.
  const tall = ({ boxOf, text }, high) => ({
    boxOf: (i) => boxOf(i) && [boxOf(i)[0], 0, boxOf(i)[2], high],
    text,
  });
  // Letters a space apart, OCR's ink 0.46 of a step across, 0.68 high: as
  // wide as their advance, they would sit at a comb's pitch.
  const letters = tall(
    cells("Ottoline", stepping(8, 20), new Array(8).fill(9.2)),
    13.7
  );
  assert.deepEqual(joined(letters), [["name", "ottoline", true]]);
  assert.deepEqual(joined(letters, true), []);
  // 20 pt cells holding 12 pt digits: the ink 8.7 high, 5.6 across.
  const digits = tall(
    cells("934000123", stepping(9, 20), new Array(9).fill(5.6)),
    8.7
  );
  assert.deepEqual(joined(digits, true), [["id", "934000123", true]]);
});
