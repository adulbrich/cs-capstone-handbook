// The defense rubric, read at build time from the CSV imported into Canvas,
// so the scoresheets never carry a second copy of a question, an item, a red
// flag, or a point value. A rubric the live sheet cannot print fails the
// build rather than the page.
//
// It lives beside the components, not under src/lib/tools/, because it
// reads the file through Vite's `?raw` import, which only the build
// resolves; node --test cannot load it. The logic it calls (parseRubricCsv,
// liveSheet) is tested on the same file read from disk
// (defense-sheets.test.mjs).

import defenseCsv from "/canvas/assignments/defense/defense-rubric.csv?raw";
import { askBreaks } from "../../../data/defense-scoresheets.mjs";
import { parseRubricCsv } from "../../../lib/rubric-csv.mjs";
import { liveSheet } from "../../../lib/tools/defense-sheets.mjs";

const LABEL = "canvas/assignments/defense/defense-rubric.csv";

/** The live sheet: `{ criteria, rule, total }`. */
export const sheet = liveSheet(
  parseRubricCsv(defenseCsv, LABEL),
  LABEL,
  askBreaks
);
