// pdf.js for the redaction check (#738): its worker, character maps,
// standard fonts, color profiles, and image decoders all from the site's
// own /vendor/ paths, which the page hands over.
import * as pdfjs from "pdfjs-dist";

/**
 * pdf.js and the document options that point it at those paths, with one
 * worker every document shares rather than one each.
 */
export function setupPdfjs(assets) {
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorker;
  const worker = new pdfjs.PDFWorker();
  return {
    documentOptions: {
      cMapPacked: true,
      cMapUrl: assets.pdfjsCMaps,
      disableFontFace: true,
      iccUrl: assets.pdfjsIccs,
      standardFontDataUrl: assets.pdfjsFonts,
      useSystemFonts: false,
      wasmUrl: assets.pdfjsWasm,
      worker,
    },
    pdfjs,
    stop: () => worker.destroy(),
  };
}
