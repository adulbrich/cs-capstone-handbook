import assert from "node:assert/strict";
import { test } from "node:test";
import { findMatches } from "./redact-match.mjs";
import { buildTerms, parseRedactRoster } from "./redact-roster.mjs";

// Invented people only.
const GROUP_EXPORT = [
  "name,canvas_user_id,user_id,login_id,sections,group_name,canvas_group_id,group_id",
  '"Quillfeather, Ottoline",7654321,934000123,quillfeo@oregonstate.edu,CS 461 001,Lantern Rover,3,4',
  '"Núñez-Aurelio, José",7654322,934000124,nunezauj@oregonstate.edu,CS 461 001,Lantern Rover,3,4',
  '"O\'Brien, Mei J",7654323,934000125,obrienm@oregonstate.edu,CS 461 001,Beacon,5,6',
  '"An, Lin",7654324,934000126,anl@oregonstate.edu,CS 461 001,Beacon,5,6',
].join("\r\n");

const GRADEBOOK_EXPORT = [
  "Student,ID,SIS User ID,SIS Login ID,Section,Sprint 1 (123)",
  "    Points Possible,,,,,10",
  '"Quillfeather, Ottoline",7654321,934000123,quillfeo,CS 461 001,9',
  ",,,,,",
].join("\n");

test("parseRedactRoster reads the group export's name, login, and IDs", () => {
  const { columns, people } = parseRedactRoster(GROUP_EXPORT);
  assert.deepEqual(columns, {
    email: ["login_id"],
    id: ["canvas_user_id", "user_id"],
    name: ["name"],
  });
  assert.deepEqual(people[0], {
    ids: ["7654321", "934000123"],
    logins: ["quillfeo@oregonstate.edu"],
    names: ["Quillfeather, Ottoline"],
  });
  assert.equal(people.length, 4);
});

test("parseRedactRoster reads the gradebook export and skips Points Possible", () => {
  const { columns, people } = parseRedactRoster(GRADEBOOK_EXPORT);
  assert.deepEqual(columns, {
    email: ["SIS Login ID"],
    id: ["ID", "SIS User ID"],
    name: ["Student"],
  });
  assert.deepEqual(people, [
    {
      ids: ["7654321", "934000123"],
      logins: ["quillfeo"],
      names: ["Quillfeather, Ottoline"],
    },
  ]);
});

test("parseRedactRoster refuses a roster with no name column", () => {
  assert.throws(
    () => parseRedactRoster("email,id\nx@example.edu,1"),
    /no name column.*email, id/su
  );
});

test("buildTerms takes every name word, the login and its pieces, and the IDs", () => {
  const terms = buildTerms(parseRedactRoster(GROUP_EXPORT).people, "");
  for (const word of [
    "quillfeather",
    "ottoline",
    "nunez",
    "aurelio",
    "jose",
    "brien",
    "obrien",
    "mei",
    "lin",
    "quillfeo",
    "nunezauj",
    "obrienm",
    "anl",
  ]) {
    assert.ok(terms.exact.has(word), word);
  }
  assert.ok(terms.capitalized.has("an"));
  assert.ok(!terms.exact.has("an"));
  // A middle initial, the email domain, and the team are not terms.
  for (const word of [
    "j",
    "o",
    "oregonstate",
    "edu",
    "lantern",
    "rover",
    "beacon",
  ]) {
    assert.ok(!terms.exact.has(word), word);
  }
  assert.deepEqual([...terms.ids].sort(), [
    "7654321",
    "7654322",
    "7654323",
    "7654324",
    "934000123",
    "934000124",
    "934000125",
    "934000126",
  ]);
  assert.ok(terms.literals.has("quillfeo@oregonstate.edu"));
});

test("buildTerms typo-matches only letter words of four or more", () => {
  const terms = buildTerms(parseRedactRoster(GROUP_EXPORT).people, "");
  assert.ok(terms.typo.includes("quillfeather"));
  assert.ok(terms.typo.includes("nunezauj"));
  assert.ok(!terms.typo.includes("mei"));
  assert.ok(!terms.typo.includes("anl"));
});

test("buildTerms splits email local parts at dots, underscores, and hyphens", () => {
  const terms = buildTerms(
    [{ ids: [], logins: ["otto.quill_feather-2@example.edu"], names: [] }],
    ""
  );
  for (const word of ["otto", "quill", "feather"]) {
    assert.ok(terms.exact.has(word), word);
  }
  assert.ok(!terms.exact.has("2"));
  assert.ok(terms.literals.has("otto.quill_feather-2"));
  assert.ok(terms.literals.has("otto.quill_feather-2@example.edu"));
});

test("buildTerms adds each extra term's words and counts every term", () => {
  const terms = buildTerms([], "ottoq42\nThe Quill\n\n");
  assert.ok(terms.exact.has("ottoq42"));
  assert.ok(terms.exact.has("the"));
  assert.ok(terms.exact.has("quill"));
  assert.equal(terms.count, 3);
});

test("buildTerms reads a handle as a name and a phone number as written", () => {
  const terms = buildTerms(
    [],
    "@ottoq\n+44 20 7946 0958\n54321\nq.ot@example.org"
  );
  assert.ok(terms.exact.has("ottoq"));
  assert.ok(terms.literals.has("+44 20 7946 0958"));
  assert.ok(terms.ids.has("442079460958"));
  assert.ok(terms.numbers.has("54321"), "too short for an ID");
  assert.ok(!terms.ids.has("54321"));
  assert.ok(terms.literals.has("q.ot@example.org"));
  assert.deepEqual(
    findMatches(
      "by @ottoq, call +44 20 7946 0958 or 442079460958, ref 54321, not 2021",
      terms,
      new Set()
    ).map((m) => m.word),
    ["ottoq", "+44 20 7946 0958", "442079460958", "54321"]
  );
});

test("buildTerms drops the words to keep, whole and as typos", () => {
  const people = [{ ids: [], logins: [], names: ["Will Marsh"] }];
  const terms = buildTerms(people, "", "will\nWills");
  assert.ok(!terms.exact.has("will"));
  assert.ok(terms.exact.has("marsh"));
  assert.ok(terms.keep.has("wills"));
  assert.deepEqual(
    findMatches("Will wills Wills Marsh", terms, new Set()).map((m) => m.word),
    ["marsh"]
  );
});
