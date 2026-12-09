// The roster the PDF redaction tool reads (#738), and the terms it looks for.
// Either Canvas export works: the group export (name, canvas_user_id,
// user_id, login_id, ...) or the gradebook export (Student, ID, SIS User ID,
// SIS Login ID, ...). Only name, login, and ID columns are read; sections,
// groups, and grades never become terms, so a team name stays. Pure
// functions, like the other tool modules.

import { parseCsv } from "./csv.mjs";
import { foldText, TYPO_MIN } from "./redact-match.mjs";

/** Header aliases, lowercase, by what the column holds. */
const HEADERS = {
  email: [
    "login_id",
    "login",
    "email",
    "email address",
    "sis login id",
    "sis_login_id",
  ],
  id: [
    "canvas_user_id",
    "user_id",
    "id",
    "sis user id",
    "sis_user_id",
    "sis_id",
    "integration id",
    "integration_id",
    "student id",
    "student_id",
  ],
  name: [
    "name",
    "student",
    "sortable_name",
    "short_name",
    "first name",
    "first_name",
    "last name",
    "last_name",
  ],
};

/** The gradebook export's second row, which holds points, not a student. */
const POINTS_ROW = "points possible";

/**
 * The roster CSV as `{ columns, people }`. `columns` names the headers read
 * for each kind (`name`, `email`, `id`), as the file spells them; each person
 * is `{ names, logins, ids }`, the non-empty cells of those columns. Throws
 * when no column holds names, since a roster read without them would redact
 * nothing.
 */
export function parseRedactRoster(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) {
    throw new Error("The roster file is empty.");
  }
  const at = { email: [], id: [], name: [] };
  const columns = { email: [], id: [], name: [] };
  for (const [i, cell] of header.entries()) {
    const key = cell.trim().toLowerCase();
    for (const [kind, aliases] of Object.entries(HEADERS)) {
      if (aliases.includes(key)) {
        at[kind].push(i);
        columns[kind].push(cell.trim());
      }
    }
  }
  if (at.name.length === 0) {
    throw new Error(
      `The roster has no name column. Its columns are: ${header.map((c) => c.trim()).join(", ")}. Load the Canvas group export or the gradebook export.`
    );
  }
  const people = [];
  for (const cells of rows) {
    const read = (kind) =>
      at[kind].map((i) => (cells[i] ?? "").trim()).filter((v) => v !== "");
    const names = read("name");
    if (
      names.length === 0 ||
      names.some((n) => n.toLowerCase() === POINTS_ROW)
    ) {
      continue;
    }
    people.push({ ids: read("id"), logins: read("email"), names });
  }
  return { columns, people };
}

const NOT_WORD = /[^\p{L}\p{N}]+/u;
const NOT_NAME_PART = /[^\p{L}\p{N}']+/u;
const LOGIN_PIECE = /[._+-]+/u;
const DIGITS = /^\d+$/u;
const LETTERS = /^\p{L}+$/u;
const HAS_LETTER = /\p{L}/u;
const NOT_DIGIT = /\D/gu;
/** An extra line read as a login: text, then "@". "@ottoq" is a handle. */
const LOGIN_LINE = /^[^@\s]+@/u;
/** The fewest digits a number on its own line is matched by. */
const NUMBER_MIN = 4;
/** The fewest digits of a number line the raw file scan looks for, as an ID's. */
const ID_MIN = 6;

/** Adds one word: two letters only when capitalized, one letter never. */
function addWord(terms, word) {
  if (word.length < 2 || DIGITS.test(word)) {
    return;
  }
  if (word.length === 2) {
    terms.capitalized.add(word);
  } else {
    terms.exact.add(word);
  }
}

/** Adds a name: each word, and a word with an apostrophe also without it. */
function addName(terms, name) {
  for (const part of foldText(name).folded.split(NOT_NAME_PART)) {
    if (part.includes("'")) {
      addWord(terms, part.replaceAll("'", ""));
    }
    for (const word of part.split(NOT_WORD)) {
      addWord(terms, word);
    }
  }
}

/** Adds a login: the whole of it, its local part, and the local part's pieces. */
function addLogin(terms, login) {
  const { folded } = foldText(login);
  const [local] = folded.split("@");
  terms.literals.add(folded);
  terms.literals.add(local);
  if (!LOGIN_PIECE.test(local)) {
    addWord(terms, local);
  }
  for (const piece of local.split(LOGIN_PIECE)) {
    addWord(terms, piece);
  }
}

/**
 * Adds a line with no letter, such as a phone number: the line as written,
 * and its digits run together, as an ID when they are as long as one, else
 * as a number matched in page text only, since PDF syntax is full of four-
 * and five-digit lengths and offsets.
 */
function addNumber(terms, line) {
  const { folded } = foldText(line);
  terms.literals.add(folded);
  const digits = folded.replace(NOT_DIGIT, "");
  if (digits.length >= ID_MIN) {
    terms.ids.add(digits);
  } else if (digits.length >= NUMBER_MIN) {
    terms.numbers.add(digits);
  }
}

/**
 * The terms to look for, from the roster's people and the extra-terms text
 * (one term per line: a login when text comes before "@", a number as
 * written when it has no letter, else a name, "@ottoq" included),
 * less the words in the keep text (one or more a line), which are never a
 * name or a typo of one:
 *
 * - `exact`: words matched whole, in any case
 * - `capitalized`: two-letter words, matched only when capitalized
 * - `ids`: the ID cells, matched with no digit beside them
 * - `numbers`: number lines too short for an ID, matched like one in page
 *   text but not in the raw file scan
 * - `typo`: the letter-only words of four or more, for typo matching
 * - `literals`: whole logins, local parts, and number lines, matched whole
 *   where a separator splits them
 * - `keep`: the words kept
 * - `count`: how many terms the roster gave
 */
export function buildTerms(people, extraText, keepText = "") {
  const terms = {
    capitalized: new Set(),
    exact: new Set(),
    ids: new Set(),
    literals: new Set(),
    numbers: new Set(),
  };
  for (const person of people) {
    for (const name of person.names) {
      addName(terms, name);
    }
    for (const login of person.logins) {
      addLogin(terms, login);
    }
    for (const id of person.ids) {
      terms.ids.add(foldText(id).folded);
    }
  }
  for (const line of extraText.split("\n")) {
    const term = line.trim();
    if (LOGIN_LINE.test(term)) {
      addLogin(terms, term);
    } else if (term !== "" && !HAS_LETTER.test(term)) {
      addNumber(terms, term);
    } else if (term !== "") {
      addName(terms, term);
    }
  }
  terms.keep = new Set(foldText(keepText).folded.split(NOT_WORD));
  terms.keep.delete("");
  for (const word of terms.keep) {
    terms.exact.delete(word);
    terms.capitalized.delete(word);
  }
  terms.typo = [...terms.exact].filter(
    (word) => word.length >= TYPO_MIN && LETTERS.test(word)
  );
  terms.count =
    terms.exact.size +
    terms.capitalized.size +
    terms.ids.size +
    terms.numbers.size;
  return terms;
}
