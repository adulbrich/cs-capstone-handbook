// One file's way through the PDF redaction tool (#738): analyze, plan from
// the analysis and the reviewer's choices, then redact, read back, and
// check. The PDF engine, OCR, and the check come in as `services`, so the
// page runs this on its workers and node --test on MuPDF in process:
//
// - `mu`: `normalize`, `open`, `read`, `render`, `close`, `redact`, as in
//   the MuPDF worker (src/components/tools/redact/mupdf-client.js)
// - `ocr.readings(png)`: a rendered page's OCR readings, each its lines of
//   `{ text, bbox }` words, the first the one a rebuilt page writes; and
//   `ocr.lanes`, how many pages OCR reads at once (1 when absent)
// - `check(bytes)`: `checkPdf`'s `{ hits, problems }` for the finished file

import { blockReasons } from "./redact-batch.mjs";
import {
  isSideways,
  ocrBoxes,
  pixelsToPage,
  textBand,
  textBoxes,
} from "./redact-boxes.mjs";
import { findMatches, holdsOnly, unmatchedText } from "./redact-match.mjs";
import { isScannedPage } from "./redact-pdf.mjs";

/** The resolution pages are drawn at for OCR. */
export const OCR_DPI = 300;

/**
 * A letter or digit: text a page holds as its own, where text of nothing
 * but spaces and characters no font maps (U+FFFD) leaves OCR alone to read it.
 */
const HAS_TEXT = /[\p{L}\p{N}]/u;

/** Points added on each side of an OCR word's box. */
const PAD = 1;

/** Redact-and-read rounds before a file still holding a match is blocked. */
export const MAX_ROUNDS = 3;

/** Whether two page-space boxes overlap. */
const overlaps = (a, b) =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Whether box `a` holds the middle of box `b`. */
const holdsMiddle = ([x0, y0, x1, y1], b) => {
  const x = (b[0] + b[2]) / 2;
  const y = (b[1] + b[3]) / 2;
  return x0 < x && x < x1 && y0 < y && y < y1;
};

/**
 * Whether an OCR box is more than twice as tall as it is wide, as a name
 * stacked three letters high, or a longer one set sideways, is: a band
 * across its middle misses its ends. A short level name's padded box can
 * be taller than wide too, and so can a name stacked two letters high.
 */
const isTall = ([x0, y0, x1, y1]) => y1 - y0 > 2 * (x1 - x0);

/**
 * A page's own text, its matches, the boxes over them (`boxes` over the
 * level matches, `sideways` over the rest, `isSideways`), and the text it
 * keeps (`unmatchedText`).
 */
async function readText(mu, key, index, terms, dictionary) {
  const read = await mu.read(key, index);
  const matches = findMatches(read.text, terms, dictionary);
  const sideways = matches.filter((match) => isSideways(read, match));
  const level = matches.filter((match) => !sideways.includes(match));
  return {
    boxes: textBoxes(read, level),
    kept: unmatchedText(read.text, matches),
    matches,
    read,
    sideways: textBoxes(read, sideways),
  };
}

/**
 * A page drawn at OCR_DPI and read by OCR, as `ocrBoxes` gives each
 * reading: the boxes and matches of every reading, and the first
 * reading's lines, each word also marked where another reading's match
 * lies over it (`markWords`): its band or the word's middle, so a padded
 * box does not take the line above or below, or its whole box when it is
 * tall (`isTall`).
 */
async function readImage({ mu, ocr }, key, index, terms, dictionary) {
  const rendered = await mu.render(key, index, OCR_DPI);
  const [first, ...others] = (await ocr.readings(rendered.png)).map((lines) =>
    ocrBoxes(lines, terms, dictionary, pixelsToPage(rendered), PAD)
  );
  const more = others.flatMap((reading) => reading.boxes);
  return {
    boxes: [...first.boxes, ...more],
    lines: markWords(first.lines, {
      tight: more.filter((box) => !isTall(box)),
      whole: more.filter(isTall),
    }),
    matches: [...first.matches, ...others.flatMap((r) => r.matches)],
  };
}

/**
 * `task(index)` for each page index below `count`, `lanes` pages at a
 * time, resolving to the results in page order; `started(index, count)`
 * as each page starts. A page that fails starts no more, and its error
 * rejects once every page under way has ended, so none is left reading a
 * file its caller closes.
 */
async function eachPage(count, lanes, task, started = () => undefined) {
  const results = [];
  let next = 0;
  let failure = null;
  const lane = async () => {
    while (next < count && !failure) {
      const index = next;
      next += 1;
      started(index, count);
      try {
        // biome-ignore lint/performance/noAwaitInLoops: a lane reads one page at a time, so only `lanes` pages' renders and OCR are in memory at once.
        results[index] = await task(index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, count) }, lane));
  if (failure) {
    throw failure.error;
  }
  return results;
}

/** How many pages OCR reads at once. */
const lanesOf = (services) => services.ocr?.lanes ?? 1;

/**
 * The hidden text of page `index`. A read that throws does not fail the
 * file: the page reads as having hidden text it cannot take alone, so it
 * is rebuilt by default.
 */
async function readHidden(mu, sourceKey, key, index) {
  try {
    return await mu.hidden(sourceKey, key, index);
  } catch {
    return { hidden: [], lies: 0, probes: [], stuck: 1 };
  }
}

/** One page's analysis, as `analyzeFile` describes it. */
async function analyzePage(
  services,
  { key, sourceKey },
  index,
  terms,
  dictionary
) {
  const text = await readText(services.mu, key, index, terms, dictionary);
  const image = await readImage(services, key, index, terms, dictionary);
  const seen = await readHidden(services.mu, sourceKey, key, index);
  const scanned = isScannedPage(text.read);
  return {
    bounds: text.read.bounds,
    hidden: seen.hidden,
    hiddenProbes: seen.probes,
    keptText: text.kept,
    lies: seen.lies,
    lines: image.lines,
    matches: [...text.matches, ...image.matches],
    ocrBoxes: image.boxes,
    ownText: HAS_TEXT.test(text.read.text),
    rebuildByDefault: scanned || seen.lies > 0 || seen.stuck > 0,
    scanned,
    sidewaysBoxes: text.sideways,
    stuck: seen.stuck,
    textBoxes: text.boxes,
    unreachableText: text.read.unreachableText,
  };
}

/**
 * Reads one file: `{ normalized, pages }`, the normalized bytes every later
 * step works on, and per page its `bounds`, whether it is `scanned` and
 * whether it has `ownText`, a letter or digit in its own text, its
 * `hidden` lines of text no reader sees, the `hiddenProbes` that take them
 * out, the `lies` and `stuck` counts of hidden glyphs
 * (`hiddenText`), whether it is rebuilt by default (`rebuildByDefault`), the
 * `textBoxes` over level matches in its own text and the `sidewaysBoxes`
 * over the rest, the `keptText` they leave, the `ocrBoxes` over matches
 * OCR read, the OCR `lines` with each word marked, the `matches`, and
 * whether it draws `unreachableText` (`readPage`).
 * `progress(index, total)` as each page starts, `ocr.lanes` pages read at
 * once, then `progress(total, total)`. Rejects with the engine's error, its `code` a RedactError code, for a file that cannot be read.
 */
export async function analyzeFile(
  services,
  bytes,
  terms,
  dictionary,
  progress = () => undefined
) {
  const { mu } = services;
  const normalized = await mu.normalize(bytes);
  const key = crypto.randomUUID();
  const sourceKey = crypto.randomUUID();
  await mu.open(sourceKey, bytes);
  try {
    const count = await mu.open(key, normalized);
    try {
      const keys = { key, sourceKey };
      const pages = await eachPage(
        count,
        lanesOf(services),
        (index) => analyzePage(services, keys, index, terms, dictionary),
        progress
      );
      progress(count, count);
      return { normalized, pages };
    } finally {
      await mu.close(key);
    }
  } finally {
    await mu.close(sourceKey);
  }
}

/**
 * `lines` with every word marked to redact that the band (`textBand`) of
 * a box in `band` or `tight` overlaps, whose middle a box in `tight`
 * holds, or that a box in `whole` overlaps. A `tight` box is OCR's, close
 * around its letters, so a word whose middle it holds lies under it, as
 * the lower letter of a name stacked two high lies below the band; a text
 * match's box reaches from its font's ascender to its descender, over the
 * empty space above a large name, where a smaller line can sit.
 */
const markWords = (lines, { band = [], tight = [], whole = [] }) =>
  lines.map((words) =>
    words.map((word) => ({
      ...word,
      redact:
        word.redact ||
        [...band, ...tight].some((box) => overlaps(textBand(box), word.box)) ||
        tight.some((box) => holdsMiddle(box, word.box)) ||
        whole.some((box) => overlaps(box, word.box)),
    }))
  );

/**
 * A rebuilt page's OCR words, each marked to redact when OCR matched it,
 * a match in the page's own text lies over it (`markWords`), or a box in
 * `drawn` touches it: a name the text layer read and OCR misread still
 * goes.
 */
const rebuiltWords = (page, drawn) =>
  markWords(page.lines, {
    band: page.textBoxes,
    whole: [...page.sidewaysBoxes, ...drawn],
  });

/**
 * A kept page's boxes: `boxes`, over each match found level in the text or
 * by OCR, its text removed along the band; and `whole`, each sideways
 * match's, each tall OCR match's (`isTall`), and each box in `drawn`.
 */
const keptBoxes = (page, drawn) => ({
  boxes: [...page.textBoxes, ...page.ocrBoxes.filter((box) => !isTall(box))],
  whole: [...page.sidewaysBoxes, ...page.ocrBoxes.filter(isTall), ...drawn],
});

/**
 * The boxes the review shows over a page as found, before any drawn by
 * hand: on a rebuilt page, the words the rebuild leaves out; on a kept
 * page, every match's box. The same rules as `planFile`, so the review
 * shows what the redaction removes.
 */
export function foundBoxes(page, rebuild) {
  if (rebuild) {
    return rebuiltWords(page, [])
      .flat()
      .filter((word) => word.redact)
      .map((word) => word.box);
  }
  const { boxes, whole } = keptBoxes(page, []);
  return [...boxes, ...whole];
}

/**
 * The redaction plan for an analyzed file, page by page, as `redactPdf`
 * takes it. `review[i]` holds the reviewer's choices for page `i`:
 * `rebuild` (true or false; the default is whether the page is a scan) and
 * `drawn`, boxes drawn by hand. A rebuilt page redacts every OCR word a
 * match lies over or a drawn box touches; a kept page redacts under every
 * box, its text as `keptBoxes` says.
 */
export function planFile(analysis, review = []) {
  return analysis.pages.map((page, index) => {
    const { drawn = [], rebuild = page.rebuildByDefault } = review[index] ?? {};
    return rebuild
      ? { rebuild: rebuiltWords(page, drawn) }
      : { ...keptBoxes(page, drawn), hidden: page.hiddenProbes };
  });
}

/**
 * What one page of the bare redaction (no black boxes) still holds, as
 * boxes. A rebuilt page holds only the words the tool wrote, so its text is
 * read again and not its image. A kept page that had something removed is
 * read both ways, since removing text can leave a shape OCR reads, and
 * gives back all its boxes when its text holds more than the analyzed
 * `page` kept (`holdsOnly`): a piece of a name its band missed. A kept page
 * with nothing removed is the page the analysis read clean.
 */
async function leftovers(
  services,
  key,
  index,
  { page, plan },
  terms,
  dictionary
) {
  const { boxes = [], rebuild, whole = [] } = plan;
  if (!rebuild && boxes.length + whole.length === 0) {
    return [];
  }
  const text = await readText(services.mu, key, index, terms, dictionary);
  if (rebuild) {
    return [...text.boxes, ...text.sideways];
  }
  const image = await readImage(services, key, index, terms, dictionary);
  const missed = holdsOnly(text.read.text, page.keptText)
    ? []
    : [...boxes, ...whole];
  return [...text.boxes, ...text.sideways, ...image.boxes, ...missed];
}

/**
 * Every page of `analysis`'s bare redaction by `plan`, read for
 * leftovers, as `analyzeFile` reads pages; `read(done, count)` once the
 * file is open and as each page is read back. A page with nothing to read
 * by OCR ends at once, so it counts pages done, not pages started.
 */
async function readBack(services, analysis, plan, terms, dictionary, read) {
  const bare = await services.mu.redact(analysis.normalized, plan, {
    blackBoxes: false,
  });
  const key = crypto.randomUUID();
  const count = await services.mu.open(key, bare);
  let done = 0;
  read(done, count);
  try {
    return await eachPage(count, lanesOf(services), async (index) => {
      const found = await leftovers(
        services,
        key,
        index,
        { page: analysis.pages[index], plan: plan[index] },
        terms,
        dictionary
      );
      done += 1;
      read(done, count);
      return found;
    });
  } finally {
    await services.mu.close(key);
  }
}

/**
 * The plan with each page's `found` boxes added, each removing all it
 * touches, text included: a box found again means its band was not
 * enough. A kept page that needed a second pass also removes the line art
 * its boxes touch, not only what they cover, since a name drawn as shapes
 * is not text.
 */
const widen = (plan, found) =>
  plan.map((page, index) => {
    const boxes = found[index];
    if (boxes.length === 0) {
      return page;
    }
    if (page.rebuild) {
      return { rebuild: markWords(page.rebuild, { whole: boxes }) };
    }
    return { ...page, touched: true, whole: [...(page.whole ?? []), ...boxes] };
  });

/**
 * The numbers of the pages `plan` keeps with something to remove that draw
 * text where the redaction does not go: only a rebuild removes it.
 */
const unreachablePages = (analysis, plan) =>
  plan.flatMap(({ boxes = [], rebuild, whole = [] }, index) =>
    !rebuild &&
    boxes.length + whole.length > 0 &&
    analysis.pages[index].unreachableText
      ? [index + 1]
      : []
  );

/**
 * Redacts an analyzed file by `plan`, reads the result back without black
 * boxes, and redacts again over anything still found, up to MAX_ROUNDS;
 * then draws the boxes and runs the check. Resolves to `{ bytes, hits,
 * leftovers, problems, rounds, unreachable }`: `bytes` is the redacted file
 * only when the file is clean, and null otherwise; `hits` and `problems`
 * are the check's, `leftovers` the page numbers still holding a match, or a
 * piece of one, when the rounds ran out, and `unreachable` those of
 * `unreachablePages`. `progress` follows the work: `{ done, pages,
 * round }` as each round reads pages back, then `{ checking: true }`.
 */
export async function finishFile(
  services,
  analysis,
  plan,
  terms,
  dictionary,
  progress = () => undefined
) {
  let pages = plan;
  let found = [];
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each round redacts what the one before it found.
    found = await readBack(
      services,
      analysis,
      pages,
      terms,
      dictionary,
      (done, count) => progress({ done, pages: count, round })
    );
    if (found.every((boxes) => boxes.length === 0)) {
      const bytes = await services.mu.redact(analysis.normalized, pages, {
        blackBoxes: true,
      });
      progress({ checking: true });
      const { hits, problems } = await services.check(bytes);
      const unreachable = unreachablePages(analysis, pages);
      const clean = hits.length + problems.length + unreachable.length === 0;
      return {
        bytes: clean ? bytes : null,
        hits,
        leftovers: [],
        problems,
        rounds: round,
        unreachable,
      };
    }
    pages = widen(pages, found);
  }
  return {
    bytes: null,
    hits: [],
    leftovers: found.flatMap((boxes, index) =>
      boxes.length > 0 ? [index + 1] : []
    ),
    problems: [],
    rounds: MAX_ROUNDS,
    unreachable: unreachablePages(analysis, pages),
  };
}

/** Whether the review keeps page `number` as drawn, rather than rebuilding it. */
const keeps = (analysis, review, number) =>
  !(review[number - 1]?.rebuild ?? analysis.pages[number - 1].rebuildByDefault);

/**
 * The numbers of the pages to rebuild as text after a run that left the
 * file blocked: every page a reason names (`blockReasons`), when each
 * reason names a page the review keeps. None when the file is clean, or
 * when a reason is the file's own or a page's already rebuilt, which no
 * rebuild clears.
 */
export function pagesToRebuild(analysis, review, result) {
  const pages = [...new Set(blockReasons(result).map((item) => item.page))];
  if (
    result.bytes ||
    pages.length === 0 ||
    !pages.every((n) => n > 0 && keeps(analysis, review, n))
  ) {
    return [];
  }
  return pages.sort((a, b) => a - b);
}

/**
 * Redacts and checks a file as `review` says (`finishFile`), then, when
 * the file is blocked on pages the review keeps (`pagesToRebuild`),
 * rebuilds those pages as text and redacts and checks the file again, as
 * a reviewer ticking each one would. Resolves to the last run's result
 * with `rebuilt`, those pages' numbers, and `review`, the review it ran
 * with. The second run's `progress` steps carry `rebuilt`.
 */
export async function finishReviewed(
  services,
  analysis,
  review,
  terms,
  dictionary,
  progress = () => undefined
) {
  const first = await finishFile(
    services,
    analysis,
    planFile(analysis, review),
    terms,
    dictionary,
    progress
  );
  const rebuilt = pagesToRebuild(analysis, review, first);
  if (rebuilt.length === 0) {
    return { ...first, rebuilt, review };
  }
  const rebuiltReview = analysis.pages.map((_, index) =>
    rebuilt.includes(index + 1)
      ? { drawn: [], ...review[index], rebuild: true }
      : review[index]
  );
  const second = await finishFile(
    services,
    analysis,
    planFile(analysis, rebuiltReview),
    terms,
    dictionary,
    (step) => progress({ ...step, rebuilt })
  );
  return { ...second, rebuilt, review: rebuiltReview };
}
