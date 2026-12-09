// The PDF work of the redaction tool (#738), on the MuPDF module passed in:
// the page loads it in a worker, node --test imports it directly. Every step
// takes bytes and gives bytes or plain data; nothing here touches the DOM or
// the network.
//
// The order is fixed: normalize once, then read, render, and redact the
// normalized bytes only, so the boxes a reviewer sees are boxes on the same
// content the redaction removes.

import { textBand } from "./redact-boxes.mjs";
import {
  concatBytes,
  mayHoldMarks,
  mayShowText,
  plainMarks,
} from "./redact-marks.mjs";

/** Why a PDF cannot be redacted: `code` is "password", "unreadable", or "empty". */
export class RedactError extends Error {
  constructor(code, options) {
    super(code, options);
    this.name = "RedactError";
    this.code = code;
  }
}

/**
 * Keep the spaces as drawn and read text outside the crop box too.
 */
const TEXT_OPTIONS = "preserve-whitespace,clip=no";

/** A page showing fewer glyphs than this over its images is a scan. */
const TEXT_LAYER_MIN = 20;

/**
 * An image covering this share of a page hides the text drawn before it,
 * and images covering this share make a page with little text a scan.
 */
const COVERING = 0.5;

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

/**
 * The one key a page rebuilt as text keeps in the source once its bounds
 * are read, so a stray reference to it from a page kept as drawn grafts
 * nothing of it, nor the page tree its `/Parent` would reach.
 */
const REBUILT_KEEP = new Set(["Type"]);

/**
 * Keys dropped from every object: attached files, metadata, app data, and
 * the layer an image or form belongs to, whose name a reader never shows.
 */
const OBJECT_DROP = ["AF", "LastModified", "Metadata", "OC", "PieceInfo"];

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

/**
 * JPEG segments that only describe the image, kept: JFIF, an ICC color
 * profile, and Adobe's color transform, by marker and the identifier each
 * starts with. Every other application segment (EXIF, XMP, Photoshop's,
 * multi-picture) and every comment can hold a name or a thumbnail, and goes;
 * so does a JFIF segment longer than JFIF_LENGTH, which holds a thumbnail.
 */
const JPEG_KEEP = new Map([
  [0xe0, "JFIF\0"],
  [0xe2, "ICC_PROFILE\0"],
  [0xee, "Adobe"],
]);
/** A JFIF segment's length with no thumbnail in it. */
const JFIF_LENGTH = 16;
const JPEG_EOI = 0xd9;
const JPEG_SOS = 0xda;
const JPEG_COM = 0xfe;

/** Whether `marker` stands alone, with no length: a restart, or TEM. */
const standalone = (marker) =>
  marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);

/** Whether a JPEG segment, its marker at `at`, describes only the image. */
function keptSegment(bytes, at, marker) {
  if (marker === JPEG_COM) {
    return false;
  }
  if (marker < 0xe0 || marker > 0xef) {
    return true;
  }
  const id = JPEG_KEEP.get(marker) ?? "";
  const length = bytes[at + 2] * 256 + bytes[at + 3];
  return (
    id !== "" &&
    [...id].every((char, i) => bytes[at + 4 + i] === char.charCodeAt(0)) &&
    (marker !== 0xe0 || length === JFIF_LENGTH)
  );
}

/** Where the entropy-coded data from `from` ends: the next marker. */
function scanEnd(bytes, from) {
  let at = from;
  while (at + 1 < bytes.length) {
    const next = bytes[at + 1];
    if (bytes[at] === 0xff && next !== 0 && !standalone(next)) {
      return at;
    }
    at += bytes[at] === 0xff ? 2 : 1;
  }
  return bytes.length;
}

/** The kept pieces of a JPEG, ending at its end marker, or null when it breaks first. */
function jpegPieces(bytes) {
  const pieces = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 1 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === JPEG_EOI) {
      pieces.push(bytes.subarray(at, at + 2));
      return pieces;
    }
    const end =
      marker === 0xff || standalone(marker)
        ? at + (marker === 0xff ? 1 : 2)
        : at + 2 + bytes[at + 2] * 256 + bytes[at + 3];
    if (end > bytes.length) {
      return null;
    }
    if (marker !== 0xff && keptSegment(bytes, at, marker)) {
      pieces.push(bytes.subarray(at, end));
    }
    at = marker === JPEG_SOS ? scanEnd(bytes, end) : end;
    if (marker === JPEG_SOS) {
      pieces.push(bytes.subarray(end, at));
    }
  }
  return null;
}

/**
 * A JPEG with nothing left but the image: no metadata segment, comment, or
 * data after its end marker (where some cameras put a second picture). The
 * same bytes when there is nothing to strip, or when the JPEG breaks before
 * its end, which the check then reports.
 */
export function stripJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return bytes;
  }
  const pieces = jpegPieces(bytes);
  const out = pieces ? concatBytes(pieces) : bytes;
  return out.length === bytes.length ? bytes : out;
}

/** Whether `obj`, a stream, is a JPEG and nothing else: DCTDecode its only filter. */
function isJpeg(obj) {
  const filter = obj.get("Filter");
  const only = filter.isArray() && filter.length === 1 ? filter.get(0) : filter;
  return only.isName() && only.asName() === "DCTDecode";
}

/**
 * Drops the OBJECT_DROP keys from every object of `doc`, and strips every
 * JPEG to its image.
 */
function dropAttached(doc) {
  for (let num = 1; num < doc.countObjects(); num += 1) {
    const ref = doc.newIndirect(num);
    const obj = ref.resolve();
    if (obj.isDictionary()) {
      for (const key of OBJECT_DROP) {
        obj.delete(key);
      }
    }
    if (ref.isStream() && isJpeg(obj)) {
      const raw = ref.readRawStream();
      const bytes = raw.asUint8Array();
      const image = stripJpeg(bytes);
      if (image !== bytes) {
        ref.writeRawStream(image);
      }
      raw.destroy();
    }
  }
}

/**
 * A content stream's bytes with its marked content plain (`plainMarks`), or
 * a RedactError when it does not parse and may hold marked content
 * (`mayHoldMarks`): what that holds could not be removed.
 */
function plainStream(bytes) {
  const plain = plainMarks(bytes);
  if (plain === null && mayHoldMarks(bytes)) {
    throw new RedactError("unreadable");
  }
  return plain ?? bytes;
}

/** Writes a stream object's content plain, when that changes it. */
function writePlain(ref) {
  const bytes = takeBytes(ref.readStream());
  const plain = plainStream(bytes);
  if (plain !== bytes) {
    ref.writeStream(plain);
  }
}

const NEWLINE = Uint8Array.of(0x0a);

/** An array of content streams joined into one, as a reader runs them. */
function joinedContent(contents) {
  return concatBytes(
    Array.from({ length: contents.length }, (_, i) => contents.get(i))
      .filter((part) => part.isStream())
      .flatMap((part) => [takeBytes(part.readStream()), NEWLINE])
  );
}

/**
 * Each page's content stream with its marked content plain, rewritten in
 * place, or as one new stream when the page has an array of them, since an
 * operator's operands may sit in the stream before it and another page may
 * share one.
 */
function plainPages(doc) {
  for (let i = 0; i < doc.countPages(); i += 1) {
    const page = doc.findPage(i);
    const contents = page.get("Contents");
    if (contents.isStream()) {
      writePlain(contents);
    } else if (contents.isArray()) {
      const bytes = joinedContent(contents);
      const plain = plainStream(bytes);
      if (plain !== bytes) {
        page.put("Contents", doc.addStream(plain, {}));
      }
    }
  }
}

/** Whether `obj` has the name `value` under `key`. */
const named = (obj, key, value) => {
  const name = obj.isDictionary() ? obj.get(key) : null;
  return Boolean(name?.isName()) && name.asName() === value;
};

/** A PDF dictionary's values or an array's elements, as an array: none for anything else. */
function values(obj) {
  const out = [];
  // biome-ignore lint/complexity/noForEach: a PDF dictionary has no iterator; forEach is MuPDF's only walk over one.
  obj.forEach((value) => {
    out.push(value);
  });
  return out;
}

/** A Type3 font's glyphs with their marked content plain, and its resources (`plainResources`). */
function plainType3(font, seen = new Set()) {
  for (const glyph of values(font.get("CharProcs"))) {
    if (glyph.isStream()) {
      writePlain(glyph);
    }
  }
  plainResources(font.get("Resources"), seen);
}

/**
 * A resource dictionary without the property lists marked content names,
 * and each Type3 font written in it directly, not as an object of its own,
 * plain (`plainType3`): the walk over the document's objects misses those.
 * `seen` holds the numbers of the resource dictionaries already walked that
 * are objects of their own, as a font's resources can name the dictionary
 * holding the font.
 */
function plainResources(resources, seen = new Set()) {
  if (!resources.isDictionary() || seen.has(resources.asIndirect())) {
    return;
  }
  if (resources.isIndirect()) {
    seen.add(resources.asIndirect());
  }
  resources.delete("Properties");
  for (const font of values(resources.get("Font"))) {
    if (!font.isIndirect() && named(font, "Subtype", "Type3")) {
      plainType3(font, seen);
    }
  }
}

/**
 * Every content stream of `doc` with its marked content plain: each
 * page's (`plainPages`), form's, tiling pattern's, and Type3 glyph's. Every
 * resource dictionary loses the property lists marked content names.
 */
function plainMarkedContent(doc) {
  plainPages(doc);
  for (let num = 1; num < doc.countObjects(); num += 1) {
    const ref = doc.newIndirect(num);
    const obj = ref.resolve();
    if (!obj.isDictionary()) {
      continue;
    }
    plainResources(obj.get("Resources"));
    const pattern = obj.get("PatternType").asNumber() === 1;
    if (ref.isStream() && (named(obj, "Subtype", "Form") || pattern)) {
      writePlain(ref);
    }
    if (named(obj, "Subtype", "Type3")) {
      plainType3(obj);
    }
  }
}

/**
 * Writes into `doc` the appearance MuPDF gives each form field of a file
 * whose form sets NeedAppearances as it opens. MuPDF lays such a field out
 * anew to draw it but keeps that layout out of the file, so `bake` would
 * draw the stored appearance instead, whose text then matches nothing the
 * file as it opens draws (`fileReason`) and reads as hidden. Setting a
 * widget's flags to themselves marks it changed, so `update` writes its new
 * appearance into the file; a widget MuPDF draws as stored when the file
 * opens, as a signed signature, stays as stored.
 */
function layOutFields(doc) {
  for (let i = 0; i < doc.countPages(); i += 1) {
    const page = doc.loadPage(i);
    try {
      for (const widget of page.getWidgets()) {
        widget.setFlags(widget.getFlags());
        widget.update();
      }
    } finally {
      page.destroy();
    }
  }
}

/**
 * The PDF with nothing hidden from the steps after it: every layer shown
 * (the layer settings removed), every page's crop box set to its media box,
 * every annotation and form field drawn into the page content (a form
 * that sets NeedAppearances as MuPDF lays it out, `layOutFields`), no
 * object's metadata or attached files, every JPEG stripped to its image
 * (`stripJpeg`), and no marked content's properties, where alternate and
 * actual text sit (`plainMarkedContent`). MuPDF reads layer settings when it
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
  if (doc.getTrailer().get("Root", "AcroForm", "NeedAppearances").asBoolean()) {
    layOutFields(doc);
  }
  doc.bake(true, true);
  plainMarkedContent(doc);
  const normalized = takeBytes(doc.saveToBuffer(""));
  const again = openPdf(mupdf, normalized);
  if (!again.getTrailer().get("Root").get("OCProperties").isNull()) {
    throw new RedactError("unreadable");
  }
  return normalized;
}

/** The area of `box` inside `bounds`. */
function areaWithin([x0, y0, x1, y1], [bx0, by0, bx1, by1]) {
  const width = Math.min(x1, bx1) - Math.max(x0, bx0);
  const height = Math.min(y1, by1) - Math.max(y0, by0);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * What a page paints, run through a device: `imageCover`, the share of the
 * page its images cover, at most 1, and `glyphsShown`, the glyphs it fills
 * or strokes that no image covering half the page or more paints over.
 * Invisible text (render mode 3, as an OCR layer is drawn) is not painted,
 * and an OCR layer drawn under its scan is painted over, so a scan shows
 * none; a slide's text drawn over its background shows all of it.
 */
function paintedLayers(mupdf, page, bounds) {
  const pageArea = areaWithin(bounds, bounds);
  let imageArea = 0;
  let glyphsShown = 0;
  const text = (painted) => {
    painted.walk({
      showGlyph() {
        glyphsShown += 1;
      },
    });
  };
  const image = (_image, ctm) => {
    const area = areaWithin(mupdf.Rect.transform([0, 0, 1, 1], ctm), bounds);
    imageArea += area;
    if (area >= pageArea * COVERING) {
      glyphsShown = 0;
    }
  };
  const device = new mupdf.Device({
    fillImage: image,
    fillImageMask: image,
    fillText: text,
    strokeText: text,
  });
  try {
    page.run(device, mupdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return {
    glyphsShown,
    imageCover: pageArea > 0 ? Math.min(1, imageArea / pageArea) : 0,
  };
}

/**
 * Whether `resources`, a resource dictionary, hold text where MuPDF's
 * redaction does not go: in a soft mask's group or a tiling pattern, or
 * in a form either draws. The redaction reaches a form drawn on the page
 * itself, so the walk goes into one only for the resources it names.
 * `hidden` says `resources` are already inside a mask or pattern; `seen`
 * holds each stream looked at, by number and `hidden`, as a reference
 * cycle can bring one back.
 */
function holdsHiddenText(resources, hidden, seen) {
  if (!resources.isDictionary()) {
    return false;
  }
  const holds = (stream, inside) => {
    const key = `${stream.asIndirect()} ${inside}`;
    if (!stream.isStream() || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return (
      (inside && mayShowText(takeBytes(stream.readStream()))) ||
      holdsHiddenText(stream.get("Resources"), inside, seen)
    );
  };
  return (
    values(resources.get("XObject")).some(
      (form) => named(form, "Subtype", "Form") && holds(form, hidden)
    ) ||
    values(resources.get("ExtGState")).some((state) => {
      const mask = state.isDictionary() ? state.get("SMask") : null;
      return Boolean(mask?.isDictionary()) && holds(mask.get("G"), true);
    }) ||
    values(resources.get("Pattern")).some(
      (pattern) =>
        pattern.isStream() &&
        pattern.get("PatternType").asNumber() === 1 &&
        holds(pattern, true)
    )
  );
}

/**
 * One page's text as MuPDF reads it: `text`, one line per "\n", with
 * `quads`, eight numbers per text unit, all zero for a line break. Units and
 * quads are in the page's own space (top-left origin, rotation applied), as
 * `bounds` is. `imageCover` and `glyphsShown` say what the page paints, for
 * the scanned-page test, and `unreachableText` whether its resources hold
 * text where the redaction does not go (`holdsHiddenText`).
 */
export function readPage(mupdf, doc, index) {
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
  const painted = paintedLayers(mupdf, page, bounds);
  page.destroy();
  const resources = doc.findPage(index).getInheritable("Resources");
  return {
    bounds,
    ...painted,
    quads: Float32Array.from(quads),
    text,
    unreachableText: holdsHiddenText(resources, false, new Set()),
  };
}

/**
 * Whether a page read by `readPage` is a scan, which the tool rebuilds as
 * text by default: images cover half of it or more, and it shows almost no
 * text over them.
 */
export const isScannedPage = ({ imageCover, glyphsShown }) =>
  imageCover >= COVERING && glyphsShown < TEXT_LAYER_MIN;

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

/** Drops every key of the dictionary `page` outside `keep`. */
function keepKeys(page, keep) {
  const keys = [];
  page.forEach((_value, key) => {
    keys.push(key);
  });
  for (const key of keys) {
    if (!keep.has(key)) {
      page.delete(key);
    }
  }
}

/** Drops every page key outside PAGE_KEEP. */
function keepPageKeys(doc) {
  for (let i = 0; i < doc.countPages(); i += 1) {
    keepKeys(doc.findPage(i), PAGE_KEEP);
  }
}

/** WinAnsi codes for the characters outside Latin-1 that WinAnsi has. */
const WIN_ANSI = new Map([
  ["\u20ac", 0x80],
  ["\u201a", 0x82],
  ["\u0192", 0x83],
  ["\u201e", 0x84],
  ["\u2026", 0x85],
  ["\u2020", 0x86],
  ["\u2021", 0x87],
  ["\u02c6", 0x88],
  ["\u2030", 0x89],
  ["\u0160", 0x8a],
  ["\u2039", 0x8b],
  ["\u0152", 0x8c],
  ["\u017d", 0x8e],
  ["\u2018", 0x91],
  ["\u2019", 0x92],
  ["\u201c", 0x93],
  ["\u201d", 0x94],
  ["\u2022", 0x95],
  ["\u2013", 0x96],
  ["\u2014", 0x97],
  ["\u02dc", 0x98],
  ["\u2122", 0x99],
  ["\u0161", 0x9a],
  ["\u203a", 0x9b],
  ["\u0153", 0x9c],
  ["\u017e", 0x9e],
  ["\u0178", 0x9f],
]);

/** A character's WinAnsi code, with "?" for one WinAnsi lacks. */
function winAnsi(char) {
  const code = char.codePointAt(0);
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
    return code;
  }
  return WIN_ANSI.get(char) ?? 0x3f;
}

const fixed = (n) => Number(n.toFixed(2));

/**
 * The content stream of a page rebuilt from OCR `lines`, each an array of
 * `{ text, box, redact }` words with boxes in page space: every kept word
 * set in Helvetica at its box, stretched to the box's width, and a black
 * box where each redacted word was, unless `blackBoxes` is false.
 * `advance(char)` is a character's width at size 1. `height` is the page's,
 * since PDF y runs up.
 */
export function rebuiltContent(lines, height, advance, blackBoxes) {
  let content = "";
  for (const words of lines) {
    if (words.length === 0) {
      continue;
    }
    const top = Math.min(...words.map((w) => w.box[1]));
    const bottom = Math.max(...words.map((w) => w.box[3]));
    const size = Math.max(4, (bottom - top) * 0.9);
    const baseline = fixed(height - (bottom - size * 0.15));
    for (const { text, box, redact } of words) {
      const [x0, y0, x1, y1] = box;
      if (redact) {
        if (blackBoxes) {
          content += `0 g ${fixed(x0 - 1)} ${fixed(height - y1 - 1)} ${fixed(x1 - x0 + 2)} ${fixed(y1 - y0 + 2)} re f\n`;
        }
        continue;
      }
      const chars = [...text];
      const natural = chars.reduce((sum, c) => sum + advance(c), 0) * size;
      const stretch =
        natural > 0
          ? Math.min(400, Math.max(25, ((x1 - x0) / natural) * 100))
          : 100;
      const hex = chars
        .map((c) => winAnsi(c).toString(16).padStart(2, "0"))
        .join("");
      content += `BT /F1 ${fixed(size)} Tf ${fixed(stretch)} Tz 1 0 0 1 ${fixed(x0)} ${baseline} Tm <${hex}> Tj ET\n`;
    }
  }
  return content;
}

/** Redacts `boxes` on `page` with MuPDF's `options` for applyRedactions. */
function redactBoxes(page, boxes, ...options) {
  for (const box of boxes) {
    page.createAnnotation("Redact").setRect(box);
  }
  page.applyRedactions(...options);
}

/**
 * Applies one kept page's removals. First the `hidden` probes, one box per
 * hidden glyph, take their text and nothing else, with no black box. Then
 * two passes over the boxes: image pixels and line art under every box go,
 * with its black box; then text, along each found box's band (`textBand`)
 * and under the whole of each box in `whole`.
 */
function applyBoxes(
  mupdf,
  doc,
  index,
  { boxes = [], hidden = [], touched = false, whole = [] },
  blackBoxes
) {
  const found = boxes.filter(finiteBox);
  const all = whole.filter(finiteBox);
  const probes = hidden.filter(finiteBox);
  if (found.length + all.length + probes.length === 0) {
    return;
  }
  const { PDFPage } = mupdf;
  const page = doc.loadPage(index);
  if (probes.length > 0) {
    page
      .createAnnotation("Redact")
      .setQuadPoints(
        probes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y0, x0, y1, x1, y1])
      );
    page.applyRedactions(
      false,
      PDFPage.REDACT_IMAGE_NONE,
      PDFPage.REDACT_LINE_ART_NONE,
      PDFPage.REDACT_TEXT_REMOVE
    );
  }
  if (found.length + all.length === 0) {
    page.destroy();
    return;
  }
  redactBoxes(
    page,
    [...found, ...all],
    blackBoxes,
    PDFPage.REDACT_IMAGE_PIXELS,
    touched
      ? PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED
      : PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
    PDFPage.REDACT_TEXT_NONE
  );
  redactBoxes(
    page,
    [...found.map(textBand), ...all],
    false,
    PDFPage.REDACT_IMAGE_NONE,
    PDFPage.REDACT_LINE_ART_NONE,
    PDFPage.REDACT_TEXT_REMOVE
  );
  page.destroy();
}

/**
 * Each rebuilt page's bounds, read before any page is stripped, so that a
 * page object listed twice keeps its size in both listings.
 */
function rebuiltBounds(doc, pages) {
  const bounds = new Map();
  for (const [index, plan] of pages.entries()) {
    if (plan?.rebuild) {
      const page = doc.loadPage(index);
      bounds.set(index, page.getBounds());
      page.destroy();
    }
  }
  return bounds;
}

/**
 * The normalized PDF redacted page by page, as `pages[i]` says:
 *
 * - `{ boxes, whole, touched, hidden }` keeps the page and first removes the
 *   text under each box of `hidden` (probes, one per glyph no reader sees),
 *   text only and with no black box; then removes what lies under
 *   each box (page space): image pixels, and line art the box covers, or
 *   touches when `touched` is true; and text along each of `boxes`' bands
 *   (`textBand`), so the lines above and below keep theirs, and under the
 *   whole of each box in `whole`.
 * - `{ rebuild: lines }` replaces the page with the text of OCR `lines`
 *   (see `rebuiltContent`): no image or drawing of the original survives.
 *
 * A page with no entry is kept whole. A black box marks each redaction
 * unless `blackBoxes` is false, which the check uses to read what is left
 * beneath. Only the pages, and what the kept ones point to, go into the new
 * file: no metadata, outline, form, attachment, annotation, or tag that a
 * reader shows survives.
 */
export function redactPdf(mupdf, bytes, pages, { blackBoxes = true } = {}) {
  const doc = openPdf(mupdf, bytes);
  const bounds = rebuiltBounds(doc, pages);
  for (const [index, plan] of pages.entries()) {
    if (plan?.rebuild) {
      keepKeys(doc.findPage(index), REBUILT_KEEP);
    } else if (plan) {
      applyBoxes(mupdf, doc, index, plan, blackBoxes);
    }
  }
  const out = new mupdf.PDFDocument();
  const map = out.newGraftMap();
  const font = new mupdf.Font("Helvetica");
  const helvetica = out.addSimpleFont(font, "Latin");
  const advance = (char) =>
    font.advanceGlyph(font.encodeCharacter(char.codePointAt(0)), 0);
  for (let i = 0; i < doc.countPages(); i += 1) {
    const lines = pages[i]?.rebuild;
    if (lines) {
      const [x0, y0, x1, y1] = bounds.get(i);
      const content = rebuiltContent(
        lines.map((words) =>
          words.map((w) => ({
            ...w,
            box: [w.box[0] - x0, w.box[1] - y0, w.box[2] - x0, w.box[3] - y0],
          }))
        ),
        y1 - y0,
        advance,
        blackBoxes
      );
      out.insertPage(
        -1,
        out.addPage(
          [0, 0, x1 - x0, y1 - y0],
          0,
          { Font: { F1: helvetica } },
          content
        )
      );
    } else {
      map.graftPage(-1, doc, i);
    }
  }
  keepPageKeys(out);
  return takeBytes(out.saveToBuffer("garbage=4,compress,clean,sanitize"));
}
