// The batch around the PDF redaction tool's files (#738): which picked files
// it takes, each page's review choices, why a finished file is blocked, and
// what the instructor downloads: the clean files under random names in one
// ZIP, each name marked when only OCR read it, and the mapping back to the
// original names. Pure, so node --test covers it; the page supplies
// the random names.

import { zipSync } from "fflate";
import { toCsv } from "./csv.mjs";

const PDF_NAME = /\.pdf$/iu;

/** The earliest time a ZIP entry can hold, given to every entry. */
const ZIP_EPOCH = new Date(1980, 0, 1);

/**
 * The picked files the batch takes, after the ones it holds: `{ added,
 * skipped }`. A file is skipped when it is not a PDF, or when its name is
 * already in the batch, since the mapping tells files apart by name.
 */
export function takeFiles(held, picked) {
  const names = new Set(held.map((file) => file.name));
  const added = [];
  const skipped = [];
  for (const file of picked) {
    if (!PDF_NAME.test(file.name) || names.has(file.name)) {
      skipped.push(file.name);
    } else {
      names.add(file.name);
      added.push(file);
    }
  }
  return { added, skipped };
}

/** Each page's review before the reviewer changes it: a scan, or a page the analysis rebuilds by default, rebuilt, no box drawn. */
export const initialReview = (analysis) =>
  analysis.pages.map((page) => ({ drawn: [], rebuild: page.rebuildByDefault }));

/**
 * What an analyzed file holds for the review's summary: `found`, the
 * different words matched on each page, summed over its pages (a word read
 * both in the text and by OCR counts once); `hidden`, the lines of hidden
 * text on the pages the review keeps, since a page rebuilt as text loses
 * all of its text; `rebuilt`, the pages its review rebuilds as text;
 * `drawn`, the boxes drawn by hand.
 */
export function reviewCounts(analysis, review) {
  return {
    drawn: review.reduce((sum, page) => sum + page.drawn.length, 0),
    found: analysis.pages.reduce(
      (sum, page) => sum + new Set(page.matches.map((m) => m.word)).size,
      0
    ),
    hidden: analysis.pages.reduce(
      (sum, page, index) =>
        review[index].rebuild ? sum : sum + page.hidden.length,
      0
    ),
    rebuilt: review.filter((page) => page.rebuild).length,
  };
}

/** Where a hidden line's baseline sits: 0.2 of its box's height above its bottom (`hiddenText`'s glyph box). */
const baselineOf = ([, y0, , y1]) => y1 - 0.2 * (y1 - y0);

/**
 * A page's hidden lines (`hiddenText` gives them in drawing order) in
 * reading order: top to bottom by baseline, then left to right. A line
 * whose baseline is within half its height of a row's first line's
 * shares that row.
 */
export function readingOrder(lines) {
  const rows = [];
  const byBaseline = [...lines].sort(
    (a, b) => baselineOf(a.box) - baselineOf(b.box)
  );
  for (const line of byBaseline) {
    const row = rows.at(-1);
    const half = (line.box[3] - line.box[1]) / 2;
    if (row && baselineOf(line.box) - baselineOf(row[0].box) <= half) {
      row.push(line);
    } else {
      rows.push([line]);
    }
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box[0] - b.box[0]));
}

/**
 * The hidden text the review removes from an analyzed file, for the
 * mapping: each kept page with hidden lines as its number, a colon, and
 * its lines in reading order (`readingOrder`) joined by " / ", pages
 * joined by "; ". Empty when there is none.
 */
export const hiddenTextOf = (analysis, review) =>
  analysis.pages
    .flatMap((page, index) =>
      review[index].rebuild || page.hidden.length === 0
        ? []
        : [
            `${index + 1}: ${readingOrder(page.hidden)
              .map((l) => l.text)
              .join(" / ")}`,
          ]
    )
    .join("; ");

/**
 * Why a finished file is blocked, one reason a line, page 0 for the file
 * itself: `{ page, reason: "hit", where, word }` for each word the check
 * found, `{ page, reason: "leftover" }` for each page still holding a match
 * when the rounds ran out, `{ page, reason: "unreachable" }` for each page
 * drawing text the redaction does not reach, `{ page, reason: "hidden" }`
 * for each kept page still holding text no reader sees, `{ page, reason:
 * "moved" }` for each kept page on which a removal moved or lost a letter,
 * and `{ page, reason: "problem", problem }` for what the check found a
 * redacted file should not hold, or could not read. A page whose letters
 * moved is named as moved alone, though letters that slid under a box can
 * also read as hidden text left, and a page with hidden text left gets no
 * line for the check's "hidden text" too. Empty for a clean file.
 */
export function blockReasons(result) {
  return [
    ...result.hits.map(({ page, where, word }) => ({
      page,
      reason: "hit",
      where,
      word,
    })),
    ...result.leftovers.map((page) => ({ page, reason: "leftover" })),
    ...result.unreachable.map((page) => ({ page, reason: "unreachable" })),
    ...result.hiddenLeft
      .filter((page) => !result.moved.includes(page))
      .map((page) => ({ page, reason: "hidden" })),
    ...result.moved.map((page) => ({ page, reason: "moved" })),
    ...result.problems
      .filter(
        ({ page, problem }) =>
          !(problem === "hidden text" && result.hiddenLeft.includes(page))
      )
      .map(({ page, problem }) => ({
        page,
        problem,
        reason: "problem",
      })),
  ];
}

/**
 * How an analyzed file was read, by its review: "ocr" when every page
 * counts as OCR's, "pdf" when none does, and "mixed". A page counts as
 * OCR's when the review rebuilds it as text from OCR, or when it has no
 * text of its own.
 */
export function textSource(analysis, review) {
  const ocr = review.filter(
    (page, index) => page.rebuild || !analysis.pages[index].ownText
  ).length;
  if (ocr === 0) {
    return "pdf";
  }
  return ocr === review.length ? "ocr" : "mixed";
}

/**
 * The name a clean file ships under: a random UUID, from `randomUUID`,
 * then "-ocr" when its `source` (`textSource`) is "ocr".
 */
export const redactedName = (randomUUID, source) =>
  `${randomUUID()}${source === "ocr" ? "-ocr" : ""}.pdf`;

/**
 * The mapping CSV: each original file name beside the name it ships under,
 * how it was read (`textSource`), and the hidden text removed from it
 * (`hiddenTextOf`).
 */
export const mappingCsv = (entries) =>
  toCsv([
    ["original_filename", "redacted_filename", "text", "hidden_text"],
    ...entries.map(({ hidden, original, redacted, source }) => [
      original,
      redacted,
      source,
      hidden,
    ]),
  ]);

/**
 * The ZIP of the clean files, each under its redacted name, stored rather
 * than compressed (a PDF is compressed already) and dated ZIP_EPOCH, so
 * the archive does not record when it was made. Entries go in the order of
 * their random names: the order files were added follows their original
 * names, which can follow the roster.
 */
export const zipFiles = (entries) =>
  zipSync(
    Object.fromEntries(
      entries
        .map(({ bytes, redacted }) => [
          redacted,
          [bytes, { level: 0, mtime: ZIP_EPOCH }],
        ])
        .sort(([a], [b]) => (a < b ? -1 : 1))
    )
  );
