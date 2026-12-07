// The redaction tool's engines (#738), started once and shared by every
// file: MuPDF in its worker, Tesseract in two a lane, pdf.js for the check, and
// the English word list. `services(terms)` is what src/lib/tools/redact-run.mjs
// takes. Every file they load comes from the site's /vendor/ paths, which the
// page hands over as `assets`.
import { checkPdf } from "../../../lib/tools/redact-check.mjs";
import { loadDictionary } from "./dictionary.js";
import { startMupdf } from "./mupdf-client.js";
import { ocrLanes, startOcr } from "./ocr.js";
import { setupPdfjs } from "./pdfjs.js";

/** Starts the engines; resolves when OCR and the word list are ready. */
export async function startEngines(assets) {
  const mu = startMupdf(assets.mupdf);
  const { documentOptions, pdfjs } = setupPdfjs(assets);
  const [ocr, dictionary] = await Promise.all([
    startOcr(assets, ocrLanes(navigator.hardwareConcurrency)),
    loadDictionary(),
  ]);
  return {
    dictionary,
    mu,
    services: (terms) => ({
      check: (bytes) =>
        checkPdf({
          bytes,
          dictionary,
          documentOptions,
          ocrImage: ocr.text,
          pdfjs,
          terms,
        }),
      mu,
      ocr,
    }),
  };
}
