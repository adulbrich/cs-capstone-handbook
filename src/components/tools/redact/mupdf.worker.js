// MuPDF in a worker for the PDF redaction tool (#738). The page sends a
// file's bytes and asks for its pages, its renders, and the redacted file,
// so the work runs off the main thread. MuPDF itself comes from the site's
// own /vendor/ path, the one URL the page hands over first; nothing here
// asks the network for anything else.
import {
  normalizePdf,
  openPdf,
  readPage,
  redactPdf,
  renderPage,
} from "../../../lib/tools/redact-pdf.mjs";
import {
  hiddenText,
  movedPages,
  shiftedPages,
} from "../../../lib/tools/redact-visible.mjs";

let mupdf = null;
/** Open documents by the key the page gave them. */
const docs = new Map();
/** The bytes each open document was opened from, by the same key. */
const bytesOf = new Map();

const ops = {
  close(key) {
    docs.get(key)?.destroy();
    docs.delete(key);
    bytesOf.delete(key);
    return true;
  },
  async init(url) {
    mupdf = await import(/* @vite-ignore */ url);
    return true;
  },
  hidden: (sourceKey, key, index) =>
    hiddenText(
      mupdf,
      {
        bytes: bytesOf.get(key),
        doc: docs.get(key),
        source: docs.get(sourceKey),
      },
      index
    ),
  moved: (before, after, pages) => movedPages(mupdf, before, after, pages),
  normalize: (bytes) => normalizePdf(mupdf, bytes),
  open(key, bytes) {
    const doc = openPdf(mupdf, bytes);
    docs.set(key, doc);
    bytesOf.set(key, bytes);
    return doc.countPages();
  },
  read: (key, index) => readPage(mupdf, docs.get(key), index),
  redact: (bytes, pages, options) => redactPdf(mupdf, bytes, pages, options),
  render: (key, index, dpi) => renderPage(mupdf, docs.get(key), index, dpi),
  shifted: (before, after, pages) => shiftedPages(mupdf, before, after, pages),
};

/** The buffers in a result, moved to the page rather than copied. */
function transfers(result) {
  if (result instanceof Uint8Array) {
    return [result.buffer];
  }
  return [result?.quads?.buffer, result?.png?.buffer].filter(Boolean);
}

self.addEventListener("message", async ({ data: { args, id, op } }) => {
  try {
    const result = await ops[op](...args);
    self.postMessage({ id, result }, transfers(result));
  } catch (error) {
    self.postMessage({
      error: {
        code: error?.code ?? null,
        message: String(error?.message ?? error),
      },
      id,
    });
  } finally {
    // Each op ends on an empty store, so no item outlives the op that
    // stored it: MuPDF 1.28.6 can carry a stored item from one document to
    // the next, and after a file with Type3 glyphs, the next file's first
    // render now and then came out as that file's.
    mupdf?.emptyStore();
  }
});
