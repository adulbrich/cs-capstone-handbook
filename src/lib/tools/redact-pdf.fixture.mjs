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

/** `words` in font `face` at `size` pt, from (`x`, `y`), in render mode `mode`. */
const shown = (face, size, x, y, words, mode = 0) =>
  `BT /${face} ${size} Tf ${mode} Tr ${x} ${y} Td (${words}) Tj ET\n`;

/** The first page of `buildHidden`: one kind of hidden text per line. */
function hiddenCases(mupdf, doc, helv) {
  const image = doc.addImage(grayImage(mupdf, 128));
  const resources = {
    ExtGState: { GS0: { ca: 0 } },
    Font: { F1: helv },
    XObject: { Im1: image },
  };
  const content = [
    text(72, 740, "Visible line"),
    `0.8 g ${text(72, 710, "Faded but readable")}0 g\n`,
    `q /GS0 gs ${text(72, 680, `Transparent ${STUDENT.first}`)}Q\n`,
    shown("F1", 0.5, 72, 650, `Tiny ${STUDENT.first}`),
    text(72, 620, `Covered ${STUDENT.last}`),
    "q 300 0 0 20 66 614 cm /Im1 Do Q\n",
    `q 400 400 10 10 re W n ${text(72, 590, `Clipped ${STUDENT.first}`)}Q\n`,
    `q ${shown("F1", 24, 72, 540, "Picture", 7)}q 200 0 0 30 66 534 cm /Im1 Do Q Q\n`,
    `q ${shown("F1", 12, 72, 500, "Unused", 7)}Q\n`,
    text(72, 470, "Lantern Rover"),
    `q /GS0 gs ${text(72, 470, "Lantern Rover")}Q\n`,
    `1 1 1 rg ${text(72, 440, `White ${STUDENT.first}`)}0 g\n`,
  ].join("");
  return doc.addPage([0, 0, 612, 792], 0, resources, content);
}

/**
 * Four pages of text no reader sees. Page 1: each kind of hidden text beside
 * visible lines (faint, transparent, tiny, covered, clipped, in a clip with a
 * picture through it, in a clip with nothing, a transparent copy of visible
 * text, white). Page 2: hidden text a pass cannot take alone, in mode 3 at
 * the same origin as visible text and shifted 3 pt. Page 3: a font whose
 * ToUnicode says "XXXX" is "OOOO". Page 4: a 3 pt note inside the box of a
 * name drawn at 24 pt.
 */
export function buildHidden(mupdf) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const lieMap = doc.addStream(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Lie def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <58> <004F> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
    {}
  );
  const liar = doc.addObject({
    BaseFont: "Helvetica",
    Encoding: "WinAnsiEncoding",
    Subtype: "Type1",
    ToUnicode: lieMap,
    Type: "Font",
  });
  const page = [0, 0, 612, 792];
  const fonts = { Font: { F1: helv, F2: liar } };
  doc.insertPage(-1, hiddenCases(mupdf, doc, helv));
  doc.insertPage(
    -1,
    doc.addPage(
      page,
      0,
      fonts,
      [
        text(72, 700, "Shown"),
        shown("F1", 12, 72, 700, "Hidden", 3),
        shown("F1", 12, 72, 660, "OnTop"),
        shown("F1", 12, 75, 660, "Behind", 3),
      ].join("")
    )
  );
  doc.insertPage(
    -1,
    doc.addPage(
      page,
      0,
      fonts,
      text(72, 700, "Plain line") + shown("F2", 12, 72, 660, "XXXX")
    )
  );
  doc.insertPage(
    -1,
    doc.addPage(
      page,
      0,
      fonts,
      shown("F1", 24, 72, 600, `Report by ${STUDENT.last}`) +
        shown("F1", 3, 200, 618, "note")
    )
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/** The answer `buildNeedAppearances` types into its form's one field. */
export const TYPED_ANSWER = "Typed answer";

/**
 * A form with the label "Name:" and one text field holding TYPED_ANSWER,
 * whose AcroForm sets NeedAppearances to `need`. The field's stored
 * appearance draws the answer 8 pt up its 20 pt box, where MuPDF's own
 * layout of the field puts it 6.4 pt up, as another program filling the
 * form lays it out.
 */
export function buildNeedAppearances(mupdf, need) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv } },
      text(72, 700, "Name:")
    )
  );
  const appearance = doc.addStream(`/Tx BMC ${text(2, 8, TYPED_ANSWER)}EMC`, {
    BBox: [0, 0, 228, 20],
    Resources: { Font: { F1: helv } },
    Subtype: "Form",
    Type: "XObject",
  });
  const field = doc.addObject({
    AP: { N: appearance },
    DA: "(/F1 12 Tf 0 g)",
    F: 4,
    FT: "Tx",
    P: doc.findPage(0),
    Rect: [72, 600, 300, 620],
    Subtype: "Widget",
    T: "(name)",
    Type: "Annot",
    V: `(${TYPED_ANSWER})`,
  });
  doc.findPage(0).put("Annots", [field]);
  doc
    .getTrailer()
    .get("Root")
    .put("AcroForm", {
      DA: "(/F1 12 Tf 0 g)",
      DR: { Font: { F1: helv } },
      Fields: [field],
      NeedAppearances: need,
    });
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

const DIGIT_NAMES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
];

/**
 * A page of the digits `chars` a 20 pt cell apart, upright on the page as
 * it shows, in a Type3 font whose FontMatrix flips y, at font size `size`
 * scaled to 12 pt by the text matrix. `design` says how the flip is met:
 * "cm", glyphs drawn y-up and the page's content matrix flipping y back;
 * "Tm", the same glyphs with the text matrix flipping y back; "down",
 * glyphs drawn y-down under an unflipped text matrix. Each glyph is a
 * filled bar.
 */
export function buildType3Digits(mupdf, { chars, design, size }) {
  const doc = new mupdf.PDFDocument();
  const down = design === "down";
  const procs = {};
  for (const name of DIGIT_NAMES) {
    procs[name] = doc.addStream(
      down
        ? "600 0 0 -700 500 100 d1 50 -700 400 700 re f"
        : "600 0 0 -100 500 700 d1 50 0 400 700 re f",
      {}
    );
  }
  const font = doc.addObject({
    CharProcs: procs,
    Encoding: {
      Differences: [48, ...DIGIT_NAMES.map((name) => doc.newName(name))],
      Type: "Encoding",
    },
    FirstChar: 48,
    FontBBox: down ? [0, -700, 500, 100] : [0, -100, 500, 700],
    FontMatrix: [0.001, 0, 0, -0.001, 0, 0],
    LastChar: 57,
    Resources: {},
    Subtype: "Type3",
    Type: "Font",
    Widths: DIGIT_NAMES.map(() => 600),
  });
  const k = 12 / size;
  const place = {
    cm: (x) => `${k} 0 0 ${k} ${x} 192`,
    down: (x) => `${k} 0 0 ${k} ${x} 600`,
    Tm: (x) => `${k} 0 0 ${-k} ${x} 600`,
  }[design];
  const shows = [...chars]
    .map((char, i) => `${place(150 + 20 * i)} Tm (${char}) Tj`)
    .join(" ");
  const flip = design === "cm" ? "1 0 0 -1 0 792 cm " : "";
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { T3: font } },
      `${flip}BT /T3 ${size} Tf ${shows} ET`
    )
  );
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * A form with the label "Student:" and one comb field holding `chars`, a
 * 20 pt cell a character, the font 12 pt. Its AcroForm sets
 * NeedAppearances to `need`. The stored appearance draws `chars` as one
 * string or, with `perCell`, each character centered in its cell, as a
 * program filling a comb field lays it out.
 */
export function buildComb(mupdf, { chars, need, perCell }) {
  const doc = new mupdf.PDFDocument();
  const font = new mupdf.Font("Helvetica");
  const helv = doc.addSimpleFont(font, "Latin");
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv } },
      text(72, 700, "Student:")
    )
  );
  const cell = 20;
  const cells = [...chars].map((char, i) => {
    const advance =
      font.advanceGlyph(font.encodeCharacter(char.codePointAt(0)), 0) * 12;
    return `1 0 0 1 ${i * cell + (cell - advance) / 2} 6 Tm (${char}) Tj`;
  });
  const drawn = perCell
    ? `BT /F1 12 Tf ${cells.join(" ")} ET\n`
    : text(2, 6, chars);
  const width = cell * [...chars].length;
  const appearance = doc.addStream(`/Tx BMC ${drawn}EMC`, {
    BBox: [0, 0, width, 20],
    Resources: { Font: { F1: helv } },
    Subtype: "Form",
    Type: "XObject",
  });
  const field = doc.addObject({
    AP: { N: appearance },
    DA: "(/F1 12 Tf 0 g)",
    F: 4,
    FT: "Tx",
    Ff: 16_777_216, // Comb, bit 25 of the field flags.
    MaxLen: [...chars].length,
    P: doc.findPage(0),
    Rect: [72, 600, 72 + width, 620],
    Subtype: "Widget",
    T: "(student)",
    Type: "Annot",
    V: `(${chars})`,
  });
  doc.findPage(0).put("Annots", [field]);
  doc
    .getTrailer()
    .get("Root")
    .put("AcroForm", {
      DA: "(/F1 12 Tf 0 g)",
      DR: { Font: { F1: helv } },
      Fields: [field],
      NeedAppearances: need,
    });
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}

/**
 * A form whose answers sit in a layer that is off when the file opens: the
 * labels "Name:" and "Date:" show, and the answers after each, the
 * student's first name and "Monday", are drawn one after the other once
 * the labels are.
 */
export function buildFormAnswers(mupdf) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const ocg = doc.addObject({ Name: "(Answers)", Type: "OCG" });
  const content = [
    text(72, 700, "Name:"),
    text(300, 700, "Date:"),
    `/OC /OC1 BDC ${text(120, 700, STUDENT.first)}${text(350, 700, "Monday")}EMC\n`,
  ].join("");
  doc.insertPage(
    -1,
    doc.addPage(
      [0, 0, 612, 792],
      0,
      { Font: { F1: helv }, Properties: { OC1: ocg } },
      content
    )
  );
  doc
    .getTrailer()
    .get("Root")
    .put("OCProperties", { D: { OFF: [ocg] }, OCGs: [ocg] });
  const buffer = doc.saveToBuffer("");
  const bytes = buffer.asUint8Array().slice();
  buffer.destroy();
  return bytes;
}
