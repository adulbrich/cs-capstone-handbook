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
