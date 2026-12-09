// Tesseract for the PDF redaction tool (#738), its workers, core, and
// English model all from the site's own /vendor/ paths (the page hands
// them over), with nothing cached, so OCR never asks another origin.
import { createWorker, OEM, PSM } from "tesseract.js";
import { laneCount, lanePool } from "../../../lib/tools/redact-lanes.mjs";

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

/** A lane: one worker per mode of MODES, in order. */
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
 * Starts Tesseract in as many lanes as `cores` cores run (`laneCount`).
 * `readings(png)` reads a rendered page's PNG bytes once in each of MODES,
 * each reading its lines of words, the automatic layout's first;
 * `text(view)` reads an RGBA view's text in each, joined, for the check.
 * Each takes the next free lane, and every lane reads alike, so a page
 * reads the same in any of them.
 */
export async function startOcr(assets, cores = 1) {
  const lanes = laneCount(cores, MODES.length);
  const { withLane } = lanePool(
    await Promise.all(Array.from({ length: lanes }, () => startLane(assets)))
  );
  return {
    lanes,
    readings(png) {
      const image = new Blob([png], { type: "image/png" });
      return withLane((workers) =>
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
      return withLane(async (workers) => {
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
