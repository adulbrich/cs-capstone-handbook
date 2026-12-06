// Tesseract for the PDF redaction tool (#738), its worker, core, and
// English model all from the site's own /vendor/ paths (the page hands
// them over), with nothing cached, so OCR never asks another origin.
import { createWorker, OEM, PSM } from "tesseract.js";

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
 * Starts Tesseract. `lines(png)` reads a rendered page's PNG bytes into
 * lines of words; `text(view)` reads an RGBA view's text, for the check.
 */
export async function startOcr(assets) {
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    cacheMethod: "none",
    corePath: assets.tesseractCore,
    langPath: assets.tesseractLang,
    workerBlobURL: false,
    workerPath: assets.tesseractWorker,
  });
  // Tesseract's own default reads a page as one block of even text and
  // drops a line far from its size, which can be a name; the automatic
  // layout reads each block apart.
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  return {
    async lines(png) {
      const image = new Blob([png], { type: "image/png" });
      const { data } = await worker.recognize(image, {}, { blocks: true });
      return linesOf(data);
    },
    async text(view) {
      const { data } = await worker.recognize(canvasOf(view));
      return data.text;
    },
  };
}
