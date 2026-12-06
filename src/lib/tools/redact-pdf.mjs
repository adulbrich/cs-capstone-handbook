// The PDF work of the redaction tool (#738), on the MuPDF module passed in:
// the page loads it in a worker, node --test imports it directly. Every step
// takes bytes and gives bytes or plain data; nothing here touches the DOM or
// the network.
//
// The order is fixed: normalize once, then read, render, and redact the
// normalized bytes only, so the boxes a reviewer sees are boxes on the same
// content the redaction removes.

/** Why a PDF cannot be redacted: `code` is "password", "unreadable", or "empty". */
export class RedactError extends Error {
  constructor(code, options) {
    super(code, options);
    this.name = "RedactError";
    this.code = code;
  }
}

/** Keep the spaces as drawn, and read text outside the crop box too. */
const TEXT_OPTIONS = "preserve-whitespace,clip=no";

/** The keys a redacted page keeps; every other page key is dropped. */
const PAGE_KEEP = new Set([
  "Contents",
  "CropBox",
  "Group",
  "MediaBox",
  "Parent",
  "Resources",
  "Rotate",
  "Type",
  "UserUnit",
]);

/** Keys dropped from every object: attached files, metadata, app data. */
const OBJECT_DROP = ["AF", "LastModified", "Metadata", "PieceInfo"];

/** Bytes out of a MuPDF buffer, copied before the buffer is freed. */
function takeBytes(buffer) {
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** The PDF open for reading, or a RedactError saying why it cannot be. */
export function openPdf(mupdf, bytes) {
  let doc;
  try {
    doc = mupdf.Document.openDocument(bytes, "application/pdf");
  } catch (error) {
    throw new RedactError("unreadable", { cause: error });
  }
  if (doc.needsPassword()) {
    throw new RedactError("password");
  }
  const pdf = doc.asPDF();
  if (!pdf) {
    throw new RedactError("unreadable");
  }
  let count = 0;
  try {
    count = pdf.countPages();
  } catch (error) {
    throw new RedactError("unreadable", { cause: error });
  }
  if (count === 0) {
    throw new RedactError("empty");
  }
  return pdf;
}

/** A PDF array of numbers as a JS array, or null. */
function numbers(obj) {
  if (!obj?.isArray()) {
    return null;
  }
  return Array.from({ length: obj.length }, (_, i) => obj.get(i).asNumber());
}

/** Drops the OBJECT_DROP keys from every object of `doc`. */
function dropAttached(doc) {
  for (let num = 1; num < doc.countObjects(); num += 1) {
    const obj = doc.newIndirect(num).resolve();
    if (obj.isDictionary()) {
      for (const key of OBJECT_DROP) {
        obj.delete(key);
      }
    }
  }
}

/**
 * The PDF with nothing hidden from the steps after it: every layer shown
 * (the layer settings removed), every page's crop box set to its media box,
 * every annotation and form field drawn into the page content, and no
 * object's metadata or attached files. MuPDF reads layer settings when it
 * opens a file, so the result is saved and opened again to confirm them
 * gone.
 *
 * The object walk happens here, on the source, and never on a document
 * saved with `garbage=3` or more: in MuPDF 1.28.6, resolving a new
 * document's objects from JavaScript before such a save strips image
 * streams.
 */
export function normalizePdf(mupdf, bytes) {
  const doc = openPdf(mupdf, bytes);
  doc.getTrailer().get("Root").delete("OCProperties");
  dropAttached(doc);
  for (let i = 0; i < doc.countPages(); i += 1) {
    const page = doc.findPage(i);
    const media = numbers(page.getInheritable("MediaBox"));
    if (media?.length === 4) {
      page.put("CropBox", media);
    }
    for (const key of ["ArtBox", "BleedBox", "TrimBox"]) {
      page.delete(key);
    }
  }
  doc.bake(true, true);
  const normalized = takeBytes(doc.saveToBuffer(""));
  const again = openPdf(mupdf, normalized);
  if (!again.getTrailer().get("Root").get("OCProperties").isNull()) {
    throw new RedactError("unreadable");
  }
  return normalized;
}

/**
 * One page's text as MuPDF reads it: `text`, one line per "\n", with
 * `quads`, eight numbers per text unit, all zero for a line break. Units and
 * quads are in page space: points, origin at the page's top left, y down,
 * rotation applied. `bounds` is the page's box in the same space.
 */
export function readPage(doc, index) {
  const page = doc.loadPage(index);
  const bounds = page.getBounds();
  const stext = page.toStructuredText(TEXT_OPTIONS);
  let text = "";
  const quads = [];
  stext.walk({
    endLine() {
      text += "\n";
      quads.push(0, 0, 0, 0, 0, 0, 0, 0);
    },
    onChar(char, _origin, _font, _size, quad) {
      for (const unit of char.split("")) {
        text += unit;
        quads.push(...quad);
      }
    },
  });
  stext.destroy();
  page.destroy();
  return { bounds, quads: Float32Array.from(quads), text };
}

/**
 * One page drawn at `dpi` on white, as PNG bytes. `x` and `y` are the
 * image's top-left pixel in device space and `scale` its pixels per point,
 * so a pixel `p` lies at `(p + x) / scale` points on the page.
 */
export function renderPage(mupdf, doc, index, dpi) {
  const scale = dpi / 72;
  const page = doc.loadPage(index);
  const pixmap = page.toPixmap(
    mupdf.Matrix.scale(scale, scale),
    mupdf.ColorSpace.DeviceRGB,
    false,
    false
  );
  const rendered = {
    height: pixmap.getHeight(),
    png: pixmap.asPNG(),
    scale,
    width: pixmap.getWidth(),
    x: pixmap.getX(),
    y: pixmap.getY(),
  };
  pixmap.destroy();
  page.destroy();
  return rendered;
}

const finiteBox = (box) =>
  box.length === 4 &&
  box.every(Number.isFinite) &&
  box[2] > box[0] &&
  box[3] > box[1];

/** Drops every page key outside PAGE_KEEP. */
function keepPageKeys(doc) {
  for (let i = 0; i < doc.countPages(); i += 1) {
    const page = doc.findPage(i);
    const keys = [];
    page.forEach((_value, key) => {
      keys.push(key);
    });
    for (const key of keys) {
      if (!PAGE_KEEP.has(key)) {
        page.delete(key);
      }
    }
  }
}

/**
 * The normalized PDF with everything under each box removed: text, image
 * pixels, and line art the box covers (or touches, on `touchedPages`).
 * `boxesByPage[i]` holds page `i`'s boxes in page space. A black box marks
 * each one unless `blackBoxes` is false, which the check uses to read what
 * is left beneath. Only the pages go into the new file: no metadata,
 * outline, form, attachment, annotation, or tag survives.
 */
export function redactPdf(
  mupdf,
  bytes,
  boxesByPage,
  { blackBoxes = true, touchedPages = [] } = {}
) {
  const doc = openPdf(mupdf, bytes);
  const touched = new Set(touchedPages);
  for (const [index, boxes] of boxesByPage.entries()) {
    const valid = (boxes ?? []).filter(finiteBox);
    if (valid.length === 0) {
      continue;
    }
    const page = doc.loadPage(index);
    for (const box of valid) {
      page.createAnnotation("Redact").setRect(box);
    }
    page.applyRedactions(
      blackBoxes,
      mupdf.PDFPage.REDACT_IMAGE_PIXELS,
      touched.has(index)
        ? mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED
        : mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
      mupdf.PDFPage.REDACT_TEXT_REMOVE
    );
    page.destroy();
  }
  const out = new mupdf.PDFDocument();
  const map = out.newGraftMap();
  for (let i = 0; i < doc.countPages(); i += 1) {
    map.graftPage(-1, doc, i);
  }
  keepPageKeys(out);
  return takeBytes(out.saveToBuffer("garbage=4,compress,clean,sanitize"));
}
