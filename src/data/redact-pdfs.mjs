// The wording of the PDF redaction tool (/tools/redact-pdfs/, #738): every
// heading, label, help line, status, and warning the page shows. An
// instructor tool, so it may name Canvas (docs/agents/tools.md). A function
// here takes the numbers and names its sentence needs, so the page holds no
// prose.

import { plural } from "./tools-text.mjs";

/** The Astro page. */
export const page = {
  description:
    "Remove students' names, emails, and IDs from PDFs in your browser, and check each file before you share it.",
  intro:
    "Give the tool the Canvas roster and the PDFs. It finds every name, email, and ID on the roster, first names alone and misspellings included, and any email address, US phone number, or number shaped like an ID; shows you each page; then removes what it found, reads each result again, and lets you download only the files that pass its check. Everything runs in this page: the roster and the PDFs never leave your browser.",
  license: "The site's code, this tool's included, is licensed under",
  licenseLink: "AGPL-3.0-or-later",
  licenseUrl: "https://www.gnu.org/licenses/agpl-3.0.html",
  notice: "Its misspelling check skips English words, from the SCOWL lists,",
  noticeLink: "under their copyright notice",
  source: "and its source is",
  sourceLink: "on GitHub",
  sourceUrl: "https://github.com/adulbrich/cs-capstone-handbook",
  title: "Redact Student Names from PDFs",
};

/** The stepper's label. */
export const stepsLabel = "Steps to redact PDFs";

/** Step 1: the roster and the word lists. */
export const rosterText = {
  cautions: [
    "Matching ignores case: a student named Will takes out every will. Put such words under words to keep.",
    "A two-letter name matches only when capitalized, and a one-letter name never.",
    "Team names stay, except a word in one that is also a student's name.",
  ],
  changed:
    "Changing the roster or either word list clears the PDFs already read, since they were read for the old words.",
  columns: ({ email, id, name }) =>
    `${[
      `Names from ${name.join(", ")}`,
      email.length > 0 ? `logins from ${email.join(", ")}` : "no login column",
      id.length > 0 ? `IDs from ${id.join(", ")}` : "no ID column",
    ].join("; ")}.`,
  counts: ({ people, terms }) =>
    `${plural(people, "student")}, ${plural(terms, "word")} to look for.`,
  drop: "Canvas roster (CSV)",
  extra: {
    help: "One a line: a nickname, a former name, a handle, or a phone number as the PDFs write it. A line with text before @ is read as a login.",
    label: "Other words to remove",
  },
  keep: {
    help: "Words to leave in even where a student's name is spelled the same, such as will or mark. Separate them with spaces or new lines.",
    label: "Words to keep",
  },
  lead: "The group export or the gradebook export. The tool reads the name, login, and ID columns and nothing else.",
  summary: ({ file, people }) => `${file}: ${plural(people, "student")}`,
  title: "Roster",
  usedIn: "steps 2, 3, and 4",
  waiting: "Load a roster with at least one student.",
};

/** Why a PDF could not be read, by RedactError code. */
const UNREADABLE = {
  empty: "It has no pages.",
  password:
    "It is locked with a password. Remove the password and add it again.",
  unreadable: "It is not a PDF the tool can read.",
};

/** Step 2: the PDFs, read and searched. */
export const filesText = {
  drop: "PDFs",
  engineError: (message) =>
    `The PDF engine or OCR did not start, so no file was read: ${message}`,
  engineStopped: "The PDF engine stopped.",
  error: (code, message) =>
    UNREADABLE[code] ?? `It could not be read: ${message}`,
  find: "Find the names",
  lead: "Each page is read twice: its own text, and its image through OCR, which finds a name in a scan, a screenshot, or a picture, so each page takes a moment.",
  loading:
    "Starting the PDF engine and OCR. The first time, the page downloads them from this site.",
  pending: "Not read yet",
  progress: ({ at, file, n, of, pages }) =>
    `Reading ${file}, file ${n} of ${of}: page ${at} of ${pages}.`,
  read: ({ found, pages, rebuild }) =>
    [
      plural(pages, "page"),
      `${plural(found, "word")} found`,
      rebuild > 0 ? `${plural(rebuild, "page")} to rebuild as text` : "",
    ]
      .filter(Boolean)
      .join(", "),
  remove: (name) => `Remove ${name}`,
  skipped: (names) =>
    `Not added: ${names.join(", ")}. Only PDFs go in, each file name once.`,
  summary: ({ failed, read }) =>
    failed > 0
      ? `${plural(read, "PDF")} read, ${failed} not readable`
      : `${plural(read, "PDF")} read`,
  title: "PDFs",
  usedIn: "steps 3 and 4",
  waiting: "Read at least one PDF, and wait for the rest.",
};

/** Step 3: each page, with what will go. */
export const reviewText = {
  clearDrawn: (n) => `Clear ${plural(n, "drawn box", "drawn boxes")}`,
  draw: "Drag across a page to box anything else to remove, such as a signature or a face; the buttons under a page take a drawn box out. Drawing needs a mouse, a pen, or touch.",
  file: ({ drawn, found, hidden, name, pages, rebuilt }) =>
    [
      name,
      plural(pages, "page"),
      `${plural(found, "word")} found`,
      hidden > 0 ? plural(hidden, "hidden line") : "",
      rebuilt > 0 ? `${rebuilt} rebuilt` : "",
      drawn > 0 ? `${drawn} drawn` : "",
    ]
      .filter(Boolean)
      .join(", "),
  found: "Found:",
  hidden: "Hidden text removed:",
  hidePreview: "Hide the result",
  image: (n) => `Page ${n} as it is, a box over each match`,
  lead: "A box marks each match the tool will remove. A page rebuilt as text keeps its words, each where it was, and drops everything else, images included. The tool rebuilds the pages it read as scans, and a note under any other page it rebuilds says why.",
  loading: "Drawing the pages.",
  nothingFound: "Nothing found on this page.",
  /**
   * Why the tool rebuilds a page as text by default, one note a reason: its
   * letters lie (`lies`), or its hidden text has no probe clear of the
   * letters a reader sees or could not be read (`stuck`).
   */
  notes: ({ lies, stuck }) =>
    [
      lies > 0
        ? "This page's letters show other text than a program reads from them, so the tool rebuilds the page as text by default."
        : "",
      stuck > 0
        ? "Hidden text on this page sits on letters a reader sees, or the tool couldn't check the page for it, so the tool rebuilds the page as text by default."
        : "",
    ].filter(Boolean),
  page: (n) => `Page ${n}`,
  previewImage: (n) => `Page ${n} redacted`,
  previewLoading: "Redacting this file for the preview.",
  rebuild: "Rebuild this page as text",
  removeBox: (n) => `Take out drawn box ${n}`,
  showPreview: "Show the result",
  summary: ({ drawn, files }) =>
    drawn > 0
      ? `${plural(files, "PDF")} reviewed, ${plural(drawn, "box", "boxes")} drawn`
      : `${plural(files, "PDF")} reviewed`,
  title: "Review each page",
  /** Why a reader can't see a line of hidden text, by the reason `hiddenText` gives. */
  why: {
    clipped: "clipped away",
    color: "the same color as behind it",
    covered: "covered by a shape or image drawn over it",
    invisible: "drawn invisible",
    layer: "in a hidden layer",
    outside: "outside the page's crop",
    tiny: "too small to read",
    transparent: "fully transparent",
  },
};

/** Where the check found a word, by the place `checkPdf` names. */
const WHERE = {
  file: "the file's bytes",
  image: "an image",
  text: "the text",
};

/** A place `checkPdf` names in words: "info Author" is a document field. */
const where = (place) =>
  WHERE[place] ??
  (place.startsWith("info ")
    ? `the document's ${place.slice(5)} field`
    : place);

const pageList = new Intl.ListFormat("en", { type: "conjunction" });
/** "page 3", "pages 3 and 7", "pages 2, 3, and 7". */
const pagesNamed = (pages) =>
  `${pages.length === 1 ? "page" : "pages"} ${pageList.format(pages.map(String))}`;

/** Step 4: redact, check, download. */
export const finishText = {
  blocked: "Blocked",
  blockedNote: (n) =>
    `${plural(n, "file")} blocked, and left out of the ZIP and the mapping. On each page named, box what the check found or rebuild the page, then redact and check the rest.`,
  changes:
    "Besides the matches, each redacted file loses what could hide a name: its metadata, bookmarks, attachments, links, form fields, and tags, alternate text included. Comments and form entries are drawn into the page before the redaction. Each page shows its full area, crop removed, and the images and drawings of its hidden layers; the tool removes text outside the crop or in a hidden layer, since no reader sees it.",
  changesTitle: "What else changes",
  clean: "Passed the check",
  hiddenColumn:
    "The mapping's hidden_text column lists the text no reader sees that the tool removed from pages it did not rebuild as text, each page's text after its number. It's the only record of that text once you leave this page.",
  lead: (rounds) =>
    `The tool removes every match, every drawn box, and text no reader sees, such as white text on a white page. It reads the result again by text and by OCR, and removes anything it still finds, up to ${plural(rounds, "round")}. Then a second PDF reader checks the finished file on its own. When only pages not yet rebuilt fail, the tool rebuilds them as text, which drops their images, and redacts and checks the file again. Only a file that passes goes in the ZIP.`,
  mapping: "Download the mapping (CSV)",
  mappingFile: "redacted-pdfs-mapping.csv",
  mappingWarning:
    "The mapping pairs each original file name with its new name, and an original name, or the hidden text removed from its file, can hold a student's name. Keep it with the roster; share only the ZIP.",
  pending: "Not redacted yet",
  progress: ({ checking, done, file, n, of, pages, rebuilt, round }) => {
    const again = rebuilt
      ? ` again with ${pagesNamed(rebuilt)} rebuilt as text`
      : "";
    const lead = `Redacting and checking ${file}${again}, file ${n} of ${of}`;
    if (checking) {
      return `${lead}: checking the result.`;
    }
    return pages
      ? `${lead}: round ${round}, ${done} of ${plural(pages, "page")} read.`
      : `${lead}.`;
  },
  reason: (item, rounds) => {
    if (item.reason === "leftover") {
      return `Page ${item.page}: a match, or a piece of one, was still there after ${plural(rounds, "round")}.`;
    }
    if (item.reason === "hidden") {
      return `Page ${item.page}: text no reader sees was still there after the redaction. Rebuild the page as text.`;
    }
    if (item.reason === "moved") {
      return `Page ${item.page}: the redaction moved letters a reader sees, or removed some it wasn't meant to. Rebuild the page as text.`;
    }
    if (item.reason === "unreachable") {
      return `Page ${item.page}: text drawn inside a mask or a pattern, which the redaction cannot reach. Rebuild the page as text.`;
    }
    if (item.reason === "problem") {
      const found = `found what a redacted file should not hold, or could not read it: ${item.problem}.`;
      return item.page > 0
        ? `Page ${item.page}: the check ${found}`
        : `The check ${found}`;
    }
    return item.page > 0
      ? `Page ${item.page}: "${item.word}" in ${where(item.where)}.`
      : `"${item.word}" in ${where(item.where)}, outside every page.`;
  },
  rebuilt: (pages) => `(${pagesNamed(pages)} rebuilt as text)`,
  failed: (message) => `Redaction stopped: ${message}`,
  review: (n) => `Review page ${n}`,
  run: "Redact and check",
  runChanged: "Redact and check the rest",
  skipOcr: (n) =>
    n === 1
      ? "Leave out the file read only through OCR"
      : `Leave out the ${n} files read only through OCR`,
  summary: ({ blocked, clean }) =>
    blocked > 0
      ? `${plural(clean, "PDF")} passed, ${blocked} blocked`
      : `${plural(clean, "PDF")} passed`,
  textColumn:
    "The mapping's text column says how each file was read: pdf, through its own text; ocr, every page rebuilt from OCR or with no text of its own, and its name ends in -ocr; or mixed.",
  title: "Redact, check, and download",
  waiting: "Redact the files, then download.",
  zip: (n) => `Download ${plural(n, "redacted PDF")} (ZIP)`,
  zipFile: "redacted-pdfs.zip",
};
