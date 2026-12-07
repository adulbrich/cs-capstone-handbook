// Tesseract for the PDF redaction tool (#738), its workers, core, and
// English model all from the site's own /vendor/ paths (the page hands
// them over), with nothing cached, so OCR never asks another origin.
import { createWorker, OEM, PSM } from "tesseract.js";

/**
 * The page layouts OCR reads each image in, one worker each: its automatic
 * layout, then sparse text, which finds a short label on a photo that the
 * layout skips. Each misses names the other reads, so every reading counts.
 */
const MODES = [PSM.AUTO, PSM.SPARSE_TEXT];

/** OCR's lines as arrays of `{ text, bbox }` words, in image pixels. */
function linesOf(data) {
  const lines = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        lines.push(
          line.words
            .filter((word) => word.text.trim() !== "")
            .map(({ bbox, text }) => ({ bbox, text }))
        );
      }
    }
  }
  return lines;
}

/** An opaque RGBA view as a canvas Tesseract reads. */
function canvasOf({ width, height, rgba }) {
  const canvas = new OffscreenCanvas(width, height);
  canvas
    .getContext("2d")
    .putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
}

/**
 * How many pages OCR reads at once. A lane is one worker per mode, each a
 * core while it reads, and OCR is nearly all of a file's time, so the
 * lanes take every core but two, which the page and MuPDF keep, up to
 * three lanes.
 */
export const ocrLanes = (cores = 1) =>
  Math.min(3, Math.max(1, Math.floor((cores - 2) / MODES.length)));

/** One worker per mode of MODES, in order. */
const startLane = (assets) =>
  Promise.all(
    MODES.map(async (mode) => {
      const worker = await createWorker("eng", OEM.LSTM_ONLY, {
        cacheMethod: "none",
        corePath: assets.tesseractCore,
        langPath: assets.tesseractLang,
        workerBlobURL: false,
        workerPath: assets.tesseractWorker,
      });
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      return worker;
    })
  );

/**
 * Starts Tesseract in `lanes` lanes. `readings(png)` reads a rendered
 * page's PNG bytes once in each of MODES, each reading its lines of words,
 * the automatic layout's first; `text(view)` reads an RGBA view's text in
 * each, joined, for the check. Each takes the next free lane, and every
 * lane reads alike, so a page reads the same in any of them.
 */
export async function startOcr(assets, lanes = 1) {
  const free = await Promise.all(
    Array.from({ length: lanes }, () => startLane(assets))
  );
  const waiting = [];
  const using = async (read) => {
    const lane =
      free.pop() ?? (await new Promise((resolve) => waiting.push(resolve)));
    try {
      return await read(lane);
    } finally {
      const next = waiting.shift();
      if (next) {
        next(lane);
      } else {
        free.push(lane);
      }
    }
  };
  return {
    lanes,
    readings(png) {
      const image = new Blob([png], { type: "image/png" });
      return using((workers) =>
        Promise.all(
          workers.map(async (worker) => {
            const { data } = await worker.recognize(
              image,
              {},
              { blocks: true }
            );
            return linesOf(data);
          })
        )
      );
    },
    text(view) {
      const canvas = canvasOf(view);
      return using(async (workers) => {
        const texts = await Promise.all(
          workers.map(
            async (worker) => (await worker.recognize(canvas)).data.text
          )
        );
        return texts.join("\n");
      });
    },
  };
}
