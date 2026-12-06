// A PDF for the redaction tests (#738), built with MuPDF: one invented
// student's name, login, and ID in every place a PDF can hold them, beside
// words that must survive.

export const STUDENT = {
  first: "Ottoline",
  id: "934000123",
  last: "Quillfeather",
  login: "quillfeo@oregonstate.edu",
};

/** Words on the fixture's pages that are not the student's. */
export const KEPT = [
  "Sprint",
  "report",
  "Team",
  "Lantern",
  "Rover",
  "Rotated",
  "Visible",
  "inside",
];

const text = (x, y, words) => `BT /F1 12 Tf ${x} ${y} Td (${words}) Tj ET\n`;

/** A gray image, 100 by 50 pixels, every pixel `level`. */
function grayImage(mupdf, level) {
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceGray,
    [0, 0, 100, 50],
    false
  );
  pixmap.getPixels().fill(level);
  return new mupdf.Image(pixmap);
}

function addPages(mupdf, doc, helv, ocg) {
  const image = doc.addImage(grayImage(mupdf, 128));
  const unpainted = doc.addImage(grayImage(mupdf, 64));
  unpainted.put(
    "Metadata",
    doc.addStream(`<x:xmpmeta>${STUDENT.last}</x:xmpmeta>`, {
      Subtype: "XML",
      Type: "Metadata",
    })
  );
  const form = doc.addStream(text(0, 10, `Signed ${STUDENT.first}`), {
    BBox: [0, 0, 300, 40],
    OC: ocg,
    Resources: { Font: { F1: helv } },
    Subtype: "Form",
    Type: "XObject",
  });
  const resources = {
    Font: { F1: helv },
    Properties: { OC1: ocg },
    XObject: { Fm1: form, Im1: image, Im2: unpainted },
  };
  const first = [
    text(72, 720, `Sprint report by ${STUDENT.first} ${STUDENT.last}`),
    text(72, 700, `Team Lantern Rover, contact ${STUDENT.login}`),
    text(72, 680, `Student ID ${STUDENT.id}`),
    "q 200 0 0 100 72 500 cm /Im1 Do Q\n",
    "q 1 0 0 1 72 440 cm /Fm1 Do Q\n",
    `1 1 1 rg ${text(72, 400, `White ${STUDENT.last}`)}0 g\n`,
    `3 Tr ${text(72, 380, `Invisible ${STUDENT.last}`)}0 Tr\n`,
    `/Span << /ActualText (${STUDENT.first}) >> BDC ${text(72, 360, "Xyzzy")}EMC\n`,
  ].join("");
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, first));
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      90,
      resources,
      text(72, 700, `Rotated page for ${STUDENT.first}`)
    )
  );
  const cropped = doc.addPage(
    [0, 0, 612, 792],
    0,
    resources,
    text(150, 600, "Kept inside the crop") +
      text(20, 20, `Corner ${STUDENT.last}`)
  );
  cropped.put("CropBox", [100, 100, 512, 692]);
  doc.insertPage(-1, cropped);
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      resources,
      `${text(72, 700, "Visible layer text")}/OC /OC1 BDC ${text(72, 650, `Layer ${STUDENT.last}`)}EMC\n`
    )
  );
}

function addAnnotations(doc, helv) {
  const page = doc.loadPage(0);
  const note = page.createAnnotation("FreeText");
  note.setRect([300, 100, 560, 130]);
  note.setContents(`Reviewed with ${STUDENT.first}`);
  note.update();
  const comment = page.createAnnotation("Text");
  comment.setRect([560, 20, 580, 40]);
  comment.setContents(STUDENT.login);
  page.createLink([72, 60, 300, 80], `mailto:${STUDENT.login}`);
  const appearance = doc.addStream(`/Tx BMC ${text(2, 6, STUDENT.last)}EMC`, {
    BBox: [0, 0, 228, 20],
    Resources: { Font: { F1: helv } },
    Subtype: "Form",
    Type: "XObject",
  });
  const widget = doc.addObject({
    AP: { N: appearance },
    DA: "(/F1 12 Tf 0 g)",
    F: 4,
    FT: "Tx",
    P: doc.findPage(0),
    Rect: [72, 150, 300, 170],
    Subtype: "Widget",
    T: "(student)",
    Type: "Annot",
    V: `(${STUDENT.last})`,
  });
  doc.findPage(0).get("Annots").push(widget);
  return widget;
}

/** The fixture PDF's bytes. */
export function buildFixture(mupdf) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const ocg = doc.addObject({
    Name: `(Draft by ${STUDENT.last})`,
    Type: "OCG",
  });
  addPages(mupdf, doc, helv, ocg);
  const widget = addAnnotations(doc, helv);
  const root = doc.getTrailer().get("Root");
  root.put("OCProperties", { D: { OFF: [ocg] }, OCGs: [ocg] });
  root.put("AcroForm", { DR: { Font: { F1: helv } }, Fields: [widget] });
  const outlines = doc.addObject({ Count: 1, Type: "Outlines" });
  const item = doc.addObject({
    Dest: [doc.findPage(0), "Fit"],
    Parent: outlines,
    Title: `(${STUDENT.first})`,
  });
  outlines.put("First", item);
  outlines.put("Last", item);
  root.put("Outlines", outlines);
  root.put(
    "Metadata",
    doc.addStream(`<dc:creator>${STUDENT.first}</dc:creator>`, {
      Subtype: "XML",
      Type: "Metadata",
    })
  );
  doc.insertEmbeddedFile(
    "notes.txt",
    doc.addEmbeddedFile(
      "notes.txt",
      "text/plain",
      `Notes from ${STUDENT.login}`,
      new Date(0),
      new Date(0)
    )
  );
  doc.getTrailer().put(
    "Info",
    doc.addObject({
      Author: `(${STUDENT.first} ${STUDENT.last})`,
      Title: `(${STUDENT.last} sprint report)`,
    })
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * A two-page scan: each page one image over the whole page, the first with
 * a hidden text layer naming the student, as a scanner's OCR leaves.
 */
export function buildScanned(mupdf) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const scan = doc.addImage(grayImage(mupdf, 200));
  const resources = { Font: { F1: helv }, XObject: { Im1: scan } };
  const paint = "q 612 0 0 792 0 0 cm /Im1 Do Q\n";
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      resources,
      `${paint}3 Tr ${text(72, 700, `Scanned page by ${STUDENT.first}`)}`
    )
  );
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, paint));
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * Two pages that each paint an image over the whole page: a slide, its text
 * drawn over its background, and a scan whose OCR text is drawn first and
 * painted over by the scan, as some older scanners leave it.
 */
export function buildSlides(mupdf) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const background = doc.addImage(grayImage(mupdf, 240));
  const resources = { Font: { F1: helv }, XObject: { Im1: background } };
  const paint = "q 960 0 0 540 0 0 cm /Im1 Do Q\n";
  const words = text(60, 440, `Demo of the parser by ${STUDENT.first}`);
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 960, 540], 0, resources, `${paint}${words}`)
  );
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 960, 540], 0, resources, `${words}${paint}`)
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * Two pages that each say "A short report" and draw the student's name
 * where MuPDF's redaction does not reach: the first inside a soft mask,
 * the second inside a tiling pattern. The name is in two-byte glyph codes,
 * so no stream holds it as text.
 */
export function buildUnreachable(mupdf) {
  const doc = new mupdf.PDFDocument();
  const font = new mupdf.Font("Helvetica");
  const fonts = {
    F1: doc.addSimpleFont(font, "Latin"),
    F2: doc.addFont(font),
  };
  const codes = [...`${STUDENT.first} ${STUDENT.last}`]
    .map((char) =>
      font.encodeCharacter(char.codePointAt(0)).toString(16).padStart(4, "0")
    )
    .join("");
  const name = `0 g 0 0 612 792 re f 1 g BT /F2 36 Tf 80 610 Td <${codes}> Tj ET\n`;
  const page = [0, 0, 612, 792];
  const mask = doc.addStream(name, {
    BBox: page,
    Group: { CS: "DeviceGray", S: "Transparency" },
    Resources: { Font: fonts },
    Subtype: "Form",
    Type: "XObject",
  });
  const pattern = doc.addStream(name, {
    BBox: page,
    PaintType: 1,
    PatternType: 1,
    Resources: { Font: fonts },
    TilingType: 1,
    Type: "Pattern",
    XStep: 612,
    YStep: 792,
  });
  const report = text(72, 700, "A short report");
  const masked = {
    ExtGState: {
      GS1: { SMask: { G: mask, S: "Luminosity", Type: "Mask" } },
    },
    Font: fonts,
  };
  doc.insertPage(
    -1,
    doc.addPage(page, 0, masked, `${report}q /GS1 gs 72 600 400 50 re f Q\n`)
  );
  doc.insertPage(
    -1,
    doc.addPage(
      page,
      0,
      { Font: fonts, Pattern: { P1: pattern } },
      `${report}q /Pattern cs /P1 scn 72 600 400 50 re f Q\n`
    )
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** A JPEG segment: `marker`, its length, and `words` as its body. */
function segment(marker, words) {
  const body = new TextEncoder().encode(words);
  const length = body.length + 2;
  return [0xff, marker, Math.floor(length / 256), length % 256, ...body];
}

/** A 32 by 16 gray JPEG, as MuPDF writes one: its JFIF segment and the image. */
function grayJpeg(mupdf) {
  const pixmap = new mupdf.Pixmap(
    mupdf.ColorSpace.DeviceRGB,
    [0, 0, 32, 16],
    false
  );
  pixmap.clear(200);
  return pixmap.asJPEG(90, false);
}

/** A page with `photo`, a JPEG, drawn small over the caption "Team Lantern". */
function photoPage(mupdf, photo) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const image = doc.addImage(new mupdf.Image(photo));
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv }, XObject: { Im1: image } },
      `q 64 0 0 32 72 680 cm /Im1 Do Q\n${text(72, 660, "Team Lantern")}`
    )
  );
  const buffer = doc.saveToBuffer("compress");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * A page holding a small photo over a short caption, as a title page holds
 * a logo: a JPEG that carries the student's name where a JPEG hides text,
 * in its EXIF, a comment, and data after its end, which no box covers.
 */
export function buildPhoto(mupdf) {
  const jpeg = grayJpeg(mupdf);
  return photoPage(
    mupdf,
    new Uint8Array([
      ...jpeg.subarray(0, 2),
      ...segment(0xe1, `Exif\0\0Artist ${STUDENT.last}`),
      ...segment(0xfe, `Taken by ${STUDENT.first}`),
      ...jpeg.subarray(2),
      ...new TextEncoder().encode(`Thumbnail ${STUDENT.last}`),
    ])
  );
}

/**
 * `jpeg`, written by MuPDF, with a one-pixel thumbnail in its JFIF
 * segment, a picture of its own that no OCR of the image reads.
 */
export function withThumbnail(jpeg) {
  // MuPDF's JFIF segment: marker, length 16, then 12 bytes of fields
  // before the thumbnail's width and height, both 0.
  return new Uint8Array([
    ...jpeg.subarray(0, 2),
    0xff,
    0xe0,
    0,
    19,
    ...jpeg.subarray(6, 18),
    1,
    1,
    0,
    0,
    0,
    ...jpeg.subarray(20),
  ]);
}

/** The photo page with a JPEG whose only extra is a JFIF thumbnail. */
export const buildThumbnail = (mupdf) =>
  photoPage(mupdf, withThumbnail(grayJpeg(mupdf)));
