// Text no reader sees, for the PDF redaction tool (#738), on the MuPDF
// side. A device that only collects records each glyph a page draws: a
// JavaScript device that forwards to a draw device renders soft masks wrong,
// so this one never draws. The file tier then judges each glyph by what the
// file says of it: its render mode, its alpha, its size, whether the file as
// it opens draws it at all, and whether it lies inside the crop. The pixel
// tier judges the rest by their effect: a glyph whose removal changes no
// pixel of its box is one no reader sees.

import { openPdf } from "./redact-pdf.mjs";

/** Dots per inch of the renders that tell whether a glyph shows. */
export const VISIBLE_DPI = 150;
/** The least change, of 255 on any channel, that shows a glyph. */
export const SHOWN = 16;
/** The least size, in points, of text a reader sees. */
export const FLOOR = 1;

/** A glyph's box, in em: from 0.2 below the baseline to 0.8 above. */
const BELOW = -0.2;
const ABOVE = 0.8;
/** How far above the baseline, in em, a glyph's first probe sits. */
const MIDDLE_UP = 0.3;
/**
 * Where a probe goes when the middle touches another glyph: the quarter
 * points of its box, as shares of its advance and of its height.
 */
const QUARTERS = [
  [0.25, 0.5],
  [0.75, 0.5],
  [0.5, 0.25],
  [0.5, 0.75],
];
/** Half a probe's side at most, in points: a 1 pt box. */
const PROBE_HALF = 0.5;
/** Two glyphs' origins this close, in points, are one glyph's. */
const SAME_SPOT = 0.5;
/**
 * How far, in points, twins' origins, box edges, and sizes may differ, and
 * a glyph's origin before and after a redaction that does not reach it.
 */
const TWIN_SPOT = 0.01;
/**
 * How far, in points, a letter's origin may move under a redaction before
 * it counts as moved.
 */
const MOVED_SPOT = 0.1;
/** Points per pixel of the renders. */
const PIXEL = 72 / VISIBLE_DPI;
/** A gap between two glyphs wider than this, in em, is a space. */
const SPACE_GAP = 0.25;
/** A gap along the baseline wider than this, in em, ends a hidden line. */
const LINE_GAP = 1;
/** A letter or digit: what `hiddenText` counts of the text that shows. */
const LETTER = /^[\p{L}\p{N}]$/u;
/** A space: never counted, though it parts the words of a line. */
const SPACE = /^\p{White_Space}$/u;
/**
 * A character never counted, and in a probe's way only in a call that
 * shows, or, in the pixel tier, a call with a glyph the file tier did not
 * judge hidden (`inTheWay`): a space, or a format character such as a
 * zero-width space, a joiner, or a soft hyphen.
 */
const BLANK = /^[\p{White_Space}\p{Cf}]$/u;
/**
 * The characters a font's map is read back over: the BMP from the space,
 * less the surrogates and the Private Use Area, where old fonts put small
 * caps and other forms of a letter.
 */
const READ_BACK = [
  [0x20, 0xd7_ff],
  [0xf9_00, 0xff_ff],
];
/**
 * A noncharacter, which MuPDF encodes as itself for a font with no
 * character map of its own, as it encodes every character of a Type3 font.
 */
const NO_MAP = 0xfd_d0;

/** Whether character `ucs` is one of `kind`, a pattern for one character. */
const isA = (kind, ucs) => kind.test(String.fromCodePoint(ucs));

/** Whether `font` has no character map of its own, as a Type3 font has not. */
const hasNoMap = (font) => font.encodeCharacter(NO_MAP) === NO_MAP;

/** The point (`x`, `y`) through the matrix `m`. */
const apply = (m, x, y) => [
  x * m[0] + y * m[2] + m[4],
  x * m[1] + y * m[3] + m[5],
];

/** Whether boxes `a` and `b` share some area. */
const touches = (a, b) =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The part of box `a` inside box `b`, empty when they do not meet. */
const meet = (a, b) => [
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
  Math.min(a[2], b[2]),
  Math.min(a[3], b[3]),
];

/** The box holding boxes `a` and `b`. */
const join = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

/** Whether box `inner` lies wholly inside box `outer`. */
const holds = (outer, inner) =>
  outer[0] <= inner[0] &&
  outer[1] <= inner[1] &&
  inner[2] <= outer[2] &&
  inner[3] <= outer[3];

/** Box `box` grown by `pad` on every side. */
const grow = ([x0, y0, x1, y1], pad) => [
  x0 - pad,
  y0 - pad,
  x1 + pad,
  y1 + pad,
];

const area = ([x0, y0, x1, y1]) => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);

/** Adds `value` to the list `map` holds under `key`. */
function addTo(map, key, value) {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

/**
 * Whether glyphs `a` and `b` are one show drawn twice, as text filled and
 * stroked at once (render mode 2) or filled and added to the clip (modes 4
 * to 6) is: one character and glyph of one font, at one size, origin, and
 * box. One probe removes both.
 */
const twins = (a, b) =>
  a.ucs === b.ucs &&
  a.gid === b.gid &&
  a.font.pointer === b.font.pointer &&
  Math.abs(a.size - b.size) <= TWIN_SPOT &&
  Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1]) <=
    TWIN_SPOT &&
  a.box.every((edge, i) => Math.abs(edge - b.box[i]) <= TWIN_SPOT);

/** The unit vector along (`x`, `y`), or along x when that has no length. */
function unit(x, y) {
  const length = Math.hypot(x, y);
  return length > 0 ? [x / length, y / length] : [1, 0];
}

/** Each glyph of `font`, by glyph ID, with the characters its map gives it. */
function charactersByGlyph(font) {
  const characters = new Map();
  for (const [first, last] of READ_BACK) {
    for (let c = first; c <= last; c += 1) {
      const gid = font.encodeCharacter(c);
      if (gid > 0) {
        addTo(characters, gid, c);
      }
    }
  }
  return characters;
}

/**
 * Whether glyph `gid` of `font` draws a letter other than `ucs`, the one it
 * reports: the font's own map gives `ucs` another glyph, and gives `gid` a
 * character that is not `ucs` once both are in NFKC, so a presentation form
 * or a ligature character counts as its letters. A glyph the map gives no
 * character, such as a small cap or a contextual form, draws a form of the
 * letter it reports, and a font with no map of its own (`NO_MAP`) tells no
 * lie. `fonts` holds each font's map read back, by the font's pointer, for
 * one page; it is read only for a glyph whose character maps elsewhere.
 */
export function drawnAsOther(font, gid, ucs, fonts = new Map()) {
  const own = font.encodeCharacter(ucs);
  if (own <= 0 || own === gid || hasNoMap(font)) {
    return false;
  }
  if (!fonts.has(font.pointer)) {
    fonts.set(font.pointer, charactersByGlyph(font));
  }
  const reported = String.fromCodePoint(ucs).normalize("NFKC");
  return (fonts.get(font.pointer).get(gid) ?? []).some(
    (c) => String.fromCodePoint(c).normalize("NFKC") !== reported
  );
}

/**
 * Records each glyph of `text`, drawn through `ctm`, onto `glyphs`, with
 * the fields of `run`, the device call drawing it. A glyph's `box` is its
 * advance across, from 0.2 em below the baseline to 0.8 em above, the box
 * MuPDF's structured text and redaction use; `middle` is where its first
 * probe goes; `matrix` maps its em square onto the page; `size` is its
 * height in points. A glyph ID below 0 is a ligature's next letter: it
 * takes the head glyph's record, with its own character and `lead` naming
 * the head, and marks the head `ligature`.
 */
function walkGlyphs(mupdf, text, ctm, run, glyphs) {
  const scale = Math.hypot(ctm[2], ctm[3]);
  let head = null;
  text.walk({
    showGlyph(font, trm, gid, ucs) {
      if (gid < 0) {
        if (head) {
          glyphs.push({ ...head, lead: head, ucs });
          head.ligature = true;
        }
        return;
      }
      const m = mupdf.Matrix.concat(trm, ctm);
      const advance = font.advanceGlyph(gid, 0);
      head = {
        ...run,
        along: unit(m[0], m[1]),
        box: mupdf.Rect.transform([0, BELOW, advance, ABOVE], m),
        advance,
        end: apply(m, advance, 0),
        font,
        gid,
        ligature: false,
        matrix: m,
        middle: apply(m, advance / 2, MIDDLE_UP),
        origin: apply(m, 0, 0),
        size: Math.hypot(trm[2], trm[3]) * scale,
        ucs,
      };
      glyphs.push(head);
    },
  });
}

/** The box of an image drawn through `ctm`: the unit square's. */
const imageBox = (mupdf, ctm) => mupdf.Rect.transform([0, 0, 1, 1], ctm);

/**
 * The bounds of `shade`, a device's fillShade wrapper, which this lets go
 * of. mupdf.js 1.28.6's `fill_shade` glue (dist/mupdf.js, line 3237) wraps
 * the device's shading with no `_wasm_keep_shade`, as Image's constructor
 * keeps its own, so the wrapper's finalizer would drop a reference it never
 * took and corrupt MuPDF's memory once garbage collection runs. The wrapper
 * is its own token in the registry its constructor has just joined, so a
 * registry missing here means mupdf.js changed how it holds shadings.
 */
function shadeBounds(mupdf, shade) {
  const registry = mupdf.Shade._finalizer;
  if (!registry) {
    throw new Error("mupdf.js changed how it holds shadings");
  }
  try {
    return shade.getBounds();
  } finally {
    registry.unregister(shade);
  }
}

/**
 * Everything on `page` the tiers read, in drawing order: `glyphs`, each
 * glyph drawn, spaces included, and `fills`, the box and order of each
 * path, image, or shading filled outside a soft mask or tiling pattern,
 * its bounds met with the clips around it (a shading's own bounds are
 * endless unless it sets a BBox). A glyph's `run` numbers its device call
 * among the text calls and `order` among all drawing calls; `kind` is
 * "fill", "stroke", "clip", or "ignore"; `alpha` the call's, 1 for a clip;
 * `masked` that it is drawn inside a soft mask or a tiling pattern, where
 * the redaction does not reach; `clip` the box the clips around it leave,
 * or null.
 */
function collect(mupdf, page) {
  const glyphs = [];
  const fills = [];
  const clips = [null];
  let depth = 0;
  let order = 0;
  let run = -1;
  const clip = (box) => {
    const around = clips.at(-1);
    clips.push(around ? meet(around, box) : box);
  };
  const fill = (box) => {
    order += 1;
    if (depth === 0) {
      const around = clips.at(-1);
      fills.push({ box: around ? meet(around, box) : box, order });
    }
  };
  const text =
    (kind, ctmAt, alphaAt) =>
    (shown, ...rest) => {
      order += 1;
      run += 1;
      const alpha = alphaAt === undefined ? 1 : rest[alphaAt];
      const call = {
        alpha,
        clip: clips.at(-1),
        kind,
        masked: depth > 0,
        order,
        run,
      };
      walkGlyphs(mupdf, shown, rest[ctmAt], call, glyphs);
    };
  const fillText = text("fill", 0, 3);
  const strokeText = text("stroke", 1, 4);
  const clipText = text("clip", 0);
  const clipStrokeText = text("clip", 1);
  const ignoreText = text("ignore", 0);
  const device = new mupdf.Device({
    beginMask() {
      depth += 1;
      clips.push(clips.at(-1));
    },
    beginTile() {
      depth += 1;
      return 0;
    },
    clipImageMask: (_image, ctm) => clip(imageBox(mupdf, ctm)),
    clipPath: (path, _evenOdd, ctm) => clip(path.getBounds(null, ctm)),
    clipStrokePath: (path, stroke, ctm) => clip(path.getBounds(stroke, ctm)),
    clipStrokeText(shown, stroke, ctm) {
      clipStrokeText(shown, stroke, ctm);
      clip(shown.getBounds(stroke, ctm));
    },
    clipText(shown, ctm) {
      clipText(shown, ctm);
      clip(shown.getBounds(null, ctm));
    },
    endMask() {
      depth -= 1;
    },
    endTile() {
      depth -= 1;
    },
    fillImage: (_image, ctm) => fill(imageBox(mupdf, ctm)),
    fillImageMask: (_image, ctm) => fill(imageBox(mupdf, ctm)),
    fillPath: (path, _evenOdd, ctm) => fill(path.getBounds(null, ctm)),
    fillShade: (shade, ctm) =>
      fill(mupdf.Rect.transform(shadeBounds(mupdf, shade), ctm)),
    fillText,
    ignoreText,
    popClip() {
      if (clips.length > 1) {
        clips.pop();
      }
    },
    strokeText,
  });
  try {
    page.run(device, mupdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return { fills, glyphs };
}

/**
 * Whether `glyphs` draw a glyph of character `ucs` and glyph ID `gid` within
 * `within` points of a point, as a function of the three. Origins go through
 * the matrix `m` first.
 */
function drawnBy(glyphs, within, m = [1, 0, 0, 1, 0, 0]) {
  const spots = new Map();
  for (const glyph of glyphs) {
    if (!glyph.lead) {
      addTo(spots, `${glyph.ucs} ${glyph.gid}`, apply(m, ...glyph.origin));
    }
  }
  return (ucs, gid, [x, y]) =>
    (spots.get(`${ucs} ${gid}`) ?? []).some(
      ([sx, sy]) => Math.hypot(sx - x, sy - y) <= within
    );
}

/**
 * Page `index` of `source`, the file as it opens, in PDF space: `drawn`,
 * whether it draws a glyph of one character and glyph ID at a spot, and
 * `crop`, its crop box.
 */
function asOpened(mupdf, source, index) {
  const page = source.loadPage(index);
  try {
    const toPdf = mupdf.Matrix.invert(page.getTransform());
    return {
      crop: mupdf.Rect.transform(page.getBounds(), toPdf),
      drawn: drawnBy(collect(mupdf, page).glyphs, SAME_SPOT, toPdf),
    };
  } finally {
    page.destroy();
  }
}

/**
 * Why the file hides `glyph`, or null: drawn invisible (render mode 3),
 * fully transparent (its call's alpha, a fill's or a stroke's, so an
 * outline over a fill at alpha 0 shows), under FLOOR, not drawn by the file
 * as it opens (in a layer that is off), or wholly outside the source's crop
 * box. `opened` is `asOpened`'s, and `toPdf` maps the page into PDF space.
 * A font with no map of its own, as Type3 is, also sends a glyph drawn as
 * its own shape as invisible text, beside the shape, so the pixels judge
 * those.
 */
function fileReason(mupdf, glyph, opened, toPdf) {
  if (glyph.kind === "ignore" && !hasNoMap(glyph.font)) {
    return "invisible";
  }
  if (glyph.alpha === 0) {
    return "transparent";
  }
  if (glyph.size < FLOOR) {
    return "tiny";
  }
  if (!opened.drawn(glyph.ucs, glyph.gid, apply(toPdf, ...glyph.origin))) {
    return "layer";
  }
  if (!touches(mupdf.Rect.transform(glyph.box, toPdf), opened.crop)) {
    return "outside";
  }
  return null;
}

/**
 * The glyphs of `tested` by color: each run, one text call, is one unit,
 * and two runs whose glyph boxes come within a pixel of each other never
 * share a color, so each run's box shows its own removal and not a
 * neighbor's. Removing part of a run can shift the rest of it, as MuPDF
 * loses a removed glyph's width, so a run goes whole.
 */
function colorRuns(tested) {
  const byRun = new Map();
  for (const glyph of tested) {
    addTo(byRun, glyph.run, glyph);
  }
  const colors = [];
  for (const glyphs of byRun.values()) {
    const run = { box: glyphs.map(({ box }) => box).reduce(join), glyphs };
    const clashes = (other) =>
      touches(grow(run.box, PIXEL), other.box) &&
      run.glyphs.some((glyph) =>
        other.glyphs.some(({ box }) => touches(grow(glyph.box, PIXEL), box))
      );
    const color = colors.find((runs) => !runs.some(clashes));
    if (color) {
      color.push(run);
    } else {
      colors.push([run]);
    }
  }
  return colors.map((runs) => runs.flatMap(({ glyphs }) => glyphs));
}

/** `page` drawn at VISIBLE_DPI on white: its pixels, copied, and their frame. */
function pixelsOf(mupdf, page) {
  mupdf.emptyStore();
  const scale = VISIBLE_DPI / 72;
  const pixmap = page.toPixmap(
    mupdf.Matrix.scale(scale, scale),
    mupdf.ColorSpace.DeviceRGB,
    false,
    true
  );
  try {
    return {
      channels: pixmap.getNumberOfComponents(),
      height: pixmap.getHeight(),
      pixels: pixmap.getPixels().slice(),
      stride: pixmap.getStride(),
      width: pixmap.getWidth(),
      x: pixmap.getX(),
      y: pixmap.getY(),
    };
  } finally {
    pixmap.destroy();
  }
}

/**
 * Page `index` of `bytes` once a text-only redaction on a copy removes the
 * glyphs `probes` touch: `pixels`, its render, and `drawn`, whether it still
 * draws a glyph of one character and glyph ID at an origin, as one the
 * redaction does not reach is.
 */
function without(mupdf, bytes, index, probes) {
  const copy = openPdf(mupdf, bytes);
  try {
    const page = copy.loadPage(index);
    page
      .createAnnotation("Redact")
      .setQuadPoints(
        probes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y0, x0, y1, x1, y1])
      );
    page.applyRedactions(
      false,
      mupdf.PDFPage.REDACT_IMAGE_NONE,
      mupdf.PDFPage.REDACT_LINE_ART_NONE,
      mupdf.PDFPage.REDACT_TEXT_REMOVE
    );
    page.destroy();
    const after = copy.loadPage(index);
    try {
      return {
        drawn: drawnBy(collect(mupdf, after).glyphs, TWIN_SPOT),
        pixels: pixelsOf(mupdf, after),
      };
    } finally {
      after.destroy();
    }
  } finally {
    copy.destroy();
  }
}

/**
 * Whether some pixel of `box` differs between renders `full` and `less` by
 * SHOWN or more on a channel. A box that holds no pixel, as a glyph with no
 * advance may give, counts as changed: nothing says its glyph is hidden.
 */
function changed(full, less, box) {
  const span = pixelSpan(full, box);
  if (!span) {
    return true;
  }
  const [x0, y0, x1, y1] = span;
  for (let y = y0; y < y1; y += 1) {
    const row = y * full.stride;
    for (
      let i = row + x0 * full.channels;
      i < row + x1 * full.channels;
      i += 1
    ) {
      if (Math.abs(full.pixels[i] - less.pixels[i]) >= SHOWN) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The pixels of `render` that `box` covers, as a column and row range
 * `[x0, y0, x1, y1]` clamped to the render, or null when it holds none or
 * `box` has no area.
 */
function pixelSpan(render, box) {
  const scale = VISIBLE_DPI / 72;
  const x0 = Math.max(0, Math.floor(box[0] * scale) - render.x);
  const y0 = Math.max(0, Math.floor(box[1] * scale) - render.y);
  const x1 = Math.min(render.width, Math.ceil(box[2] * scale) - render.x);
  const y1 = Math.min(render.height, Math.ceil(box[3] * scale) - render.y);
  return area(box) === 0 || x0 >= x1 || y0 >= y1 ? null : [x0, y0, x1, y1];
}

/**
 * The median of each channel of the pixels of `render` that `box` covers,
 * or null when it covers none: in a render without a glyph's run, what is
 * behind the glyph.
 */
function background(render, box) {
  const span = pixelSpan(render, box);
  if (!span) {
    return null;
  }
  const [x0, y0, x1, y1] = span;
  return Array.from({ length: render.channels }, (_, channel) => {
    const values = new Uint8Array((x1 - x0) * (y1 - y0));
    let at = 0;
    for (let y = y0; y < y1; y += 1) {
      const row = y * render.stride + channel;
      for (let x = x0; x < x1; x += 1) {
        values[at] = render.pixels[row + x * render.channels];
        at += 1;
      }
    }
    return values.sort()[Math.floor(values.length / 2)];
  });
}

/**
 * Why no reader sees `glyph`, which the pixels show hidden: it is drawn
 * as invisible text (`fileReason` leaves a font with no map to the
 * pixels); its box lies outside the clips around it; a fill, image, or
 * shading drawn later covers it (`fills`, `collect`'s); it is a clip
 * (render mode 7) with nothing drawn through it; or it is the color of
 * what is behind it.
 */
function pixelReason(glyph, fills) {
  if (glyph.kind === "ignore") {
    return "invisible";
  }
  if (glyph.clip && !touches(glyph.box, glyph.clip)) {
    return "clipped";
  }
  if (
    fills.some(({ box, order }) => order > glyph.order && holds(box, glyph.box))
  ) {
    return "covered";
  }
  return glyph.kind === "clip" ? "invisible" : "color";
}

/**
 * Judges each glyph of `tested`, the glyphs of page `index` the file tier
 * leaves, by its pixels, and adds each hidden one to `verdicts` with its
 * reason. `page` is the page loaded from `bytes`, `fills` its fills, and
 * `obstacles` every glyph on it a probe must miss (`inTheWay`). Each color
 * of runs is removed from a copy at once, by one probe per glyph
 * (`probeFor`) or, for a glyph with none, its whole box, which may take its
 * neighbors too: a space among them moves the rest of its line, which then
 * reads as a change. A glyph is hidden when no pixel of its box changes by
 * SHOWN. One the copy
 * still draws was not reached, as in a pattern MuPDF draws as one tile
 * with no tile call, and counts as shown.
 */
function pixelTier(
  mupdf,
  { bytes, fills, index, page },
  obstacles,
  tested,
  verdicts
) {
  const full = pixelsOf(mupdf, page);
  for (const glyphs of colorRuns(tested)) {
    const less = without(
      mupdf,
      bytes,
      index,
      glyphs.map((glyph) => probeFor(glyph, obstacles) ?? glyph.box)
    );
    for (const glyph of glyphs) {
      const reached = !less.drawn(glyph.ucs, glyph.gid, glyph.origin);
      if (reached && !changed(full, less.pixels, glyph.box)) {
        verdicts.set(glyph, pixelReason(glyph, fills));
      }
    }
    oneColorPerRun(glyphs, verdicts, less.pixels);
  }
}

/**
 * Drops each "color" verdict of `glyphs`, one color's glyphs, whose run has
 * a glyph that shows on the same background: `background` in `less`, the
 * render without those runs, within SHOWN on every channel. One device call
 * paints in one color, so a letter that changes nothing only by its color,
 * as a thin stem of faint gray can, shows when another letter of its call
 * shows over the same ground; on another ground, as white letters running
 * off a dark box onto the page, it stays hidden. Clipped, covered, and
 * invisible glyphs keep their verdicts, glyph by glyph.
 */
function oneColorPerRun(glyphs, verdicts, less) {
  const byRun = new Map();
  for (const glyph of glyphs) {
    addTo(byRun, glyph.run, glyph);
  }
  for (const run of byRun.values()) {
    const faded = run.filter((glyph) => verdicts.get(glyph) === "color");
    const shown = run.filter((glyph) => !verdicts.has(glyph));
    if (faded.length === 0 || shown.length === 0) {
      continue;
    }
    const grounds = shown
      .map((glyph) => background(less, glyph.box))
      .filter(Boolean);
    for (const glyph of faded) {
      const ground = background(less, glyph.box);
      const same = (other) =>
        other.every(
          (level, channel) => Math.abs(level - ground[channel]) < SHOWN
        );
      if (ground && grounds.some(same)) {
        verdicts.delete(glyph);
      }
    }
  }
}

/**
 * Drops from `verdicts` each hidden glyph sharing half its box or more
 * with a glyph of the same character that shows: neither hidden nor in
 * `lying`. A copy of shown text on its very spot, as a gradient heading
 * draws, is text a reader sees.
 */
function keepShown(heads, verdicts, lying) {
  const shown = new Map();
  for (const glyph of heads) {
    if (!(verdicts.has(glyph) || lying.has(glyph))) {
      addTo(shown, glyph.ucs, glyph);
    }
  }
  for (const glyph of [...verdicts.keys()]) {
    const half = area(glyph.box) / 2;
    const onShown = (shown.get(glyph.ucs) ?? []).some((other) => {
      const shared = area(meet(glyph.box, other.box));
      return shared > 0 && shared >= half;
    });
    if (onShown) {
      verdicts.delete(glyph);
    }
  }
}

/**
 * A box inside `glyph`'s that touches no glyph of `obstacles` but `glyph`
 * and its twins, so a text-only redaction there removes `glyph` and none
 * of them, or null. It sits at the glyph's middle, else at a quarter point
 * of its box, both through the glyph's matrix, and is 1 pt across, or less
 * for a glyph under 2 pt so it stays inside its own box.
 */
function probeFor(glyph, obstacles) {
  const [x0, y0, x1, y1] = glyph.box;
  const half = Math.min(PROBE_HALF, Math.min(x1 - x0, y1 - y0) / 4);
  const spots = [
    glyph.middle,
    ...QUARTERS.map(([across, up]) =>
      apply(glyph.matrix, glyph.advance * across, BELOW + (ABOVE - BELOW) * up)
    ),
  ];
  for (const [x, y] of spots) {
    const probe = [x - half, y - half, x + half, y + half];
    const blocks = (other) =>
      other !== glyph && !twins(other, glyph) && touches(probe, other.box);
    if (!obstacles.some(blocks)) {
      return probe;
    }
  }
  return null;
}

/**
 * `obstacles`, the glyphs a probe must miss, and each glyph of `blanks`
 * whose run (one device call) has a glyph of `shown`: removing a space
 * from a call that shows moves the rest of its line, as MuPDF drops the
 * space's width, and can move it into the box of the glyph probed.
 */
function inTheWay(obstacles, shown, blanks) {
  const runs = new Set(shown.map(({ run }) => run));
  return [...obstacles, ...blanks.filter(({ run }) => runs.has(run))];
}

/**
 * The removal of the hidden glyphs in `verdicts`, once every verdict is in:
 * `probes`, one per hidden glyph that a probe clear of every glyph of
 * `heads` that shows, and of each glyph of `blanks` in its call
 * (`inTheWay`), can take, and `stuck`, how many have none. A hidden
 * glyph never blocks another's probe, since both go. One in `echoes` goes
 * with its twin's probe.
 */
function removal(heads, verdicts, echoes, blanks) {
  const shown = heads.filter((glyph) => !verdicts.has(glyph));
  const obstacles = inTheWay(shown, shown, blanks);
  const probes = [];
  let stuck = 0;
  for (const glyph of verdicts.keys()) {
    if (!echoes.has(glyph)) {
      const probe = probeFor(glyph, obstacles);
      if (probe) {
        probes.push(probe);
      } else {
        stuck += 1;
      }
    }
  }
  return { probes, stuck };
}

/** Whether glyph `b` sits on glyph `a`'s baseline, within half their height. */
function onBaseline(a, b) {
  const [dx, dy] = [b.origin[0] - a.origin[0], b.origin[1] - a.origin[1]];
  const off = Math.abs(a.along[0] * dy - a.along[1] * dx);
  return off <= Math.max(a.size, b.size) / 2;
}

/**
 * Whether glyph `b` starts more than a quarter em from glyph `a`'s end,
 * ahead of it or back, as a second string drawn over the first does.
 */
function spacedApart(a, b) {
  const [dx, dy] = [b.origin[0] - a.end[0], b.origin[1] - a.end[1]];
  const gap = a.along[0] * dx + a.along[1] * dy;
  return Math.abs(gap) > SPACE_GAP * Math.max(a.size, b.size);
}

/** The span of box `box` along the unit vector `along`: its least and most. */
function spanAlong([x0, y0, x1, y1], along) {
  const ends = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([x, y]) => x * along[0] + y * along[1]);
  return [Math.min(...ends), Math.max(...ends)];
}

/**
 * Whether glyph `b`'s box starts more than LINE_GAP em of the larger size
 * along the baseline past `box`, the box so far of a line that glyph `a`
 * ends, as an answer in the next blank of a form does. A glyph that
 * overlaps the line or lies behind it is not past it.
 */
function pastLine(box, a, b) {
  const [, end] = spanAlong(box, a.along);
  const [start] = spanAlong(b.box, a.along);
  return start - end > LINE_GAP * Math.max(a.size, b.size);
}

/**
 * The hidden glyphs of `glyphs` as lines, in drawing order: glyphs one
 * after another with one reason, on one baseline, join one line, with a
 * space where a space glyph sat between them or they are more than a
 * quarter em apart. A glyph that shows ends the line, and so does one more
 * than an em past it along the baseline (`pastLine`), so a line's box
 * holds no visible text between its words; one in `echoes`, a hidden
 * glyph's twin, is passed over.
 */
function hiddenLines(glyphs, verdicts, echoes) {
  const lines = [];
  let line = null;
  let last = null;
  let spaced = false;
  for (const glyph of glyphs) {
    if (isA(BLANK, glyph.ucs)) {
      spaced = spaced || isA(SPACE, glyph.ucs);
      continue;
    }
    if (echoes.has(glyph.lead ?? glyph)) {
      continue;
    }
    const reason = verdicts.get(glyph.lead ?? glyph);
    const letter = String.fromCodePoint(glyph.ucs);
    if (!reason) {
      line = null;
    } else if (
      line?.reason === reason &&
      onBaseline(last, glyph) &&
      !pastLine(line.box, last, glyph)
    ) {
      const space = !glyph.lead && (spaced || spacedApart(last, glyph));
      line.text += space ? ` ${letter}` : letter;
      line.box = join(line.box, glyph.box);
    } else {
      line = { box: glyph.box, reason, text: letter };
      lines.push(line);
    }
    last = glyph;
    spaced = false;
  }
  return lines;
}

/** The hidden glyphs that are a twin of a hidden glyph drawn before them. */
function echoesOf(verdicts) {
  const echoes = new Set();
  const seen = new Map();
  for (const glyph of verdicts.keys()) {
    const key = `${glyph.ucs} ${glyph.gid}`;
    if ((seen.get(key) ?? []).some((first) => twins(first, glyph))) {
      echoes.add(glyph);
    } else {
      addTo(seen, key, glyph);
    }
  }
  return echoes;
}

/**
 * The text page `index` holds that no reader sees. `source` is the file as
 * it opens and `doc` the normalized file (`normalizePdf`), both open as
 * PDFDocuments, and `bytes` the normalized file's bytes. Each glyph is
 * judged by the file first: drawn invisible, fully transparent, under
 * FLOOR, in a layer that is off when the file opens, or wholly outside the
 * source's crop box. The rest are judged by their pixels (`pixelTier`):
 * clipped away, covered, a clip with nothing drawn through it, or the
 * color of what is behind them, which holds only when no other glyph of
 * the same call shows on the same background (`oneColorPerRun`). A glyph
 * inside a soft mask or tiling pattern counts as shown.
 *
 * `hidden` lists the hidden text as lines, `{ text, box, reason }`, in
 * drawing order, `box` in page space (as `readPage` quads and Redact
 * annotations are). `probes` holds one box per hidden glyph that a
 * text-only redaction can take with no glyph that shows and no space of a
 * call that shows (`removal`), and `stuck` counts the hidden glyphs with
 * none; a show drawn twice (`twins`) is one glyph. `letters` counts the
 * letters and digits that show, a ligature's each. `lies` counts glyphs
 * drawn as another letter (`drawnAsOther`), which a page rebuilt as text
 * replaces.
 */
export function hiddenText(mupdf, { source, doc, bytes }, index) {
  const page = doc.loadPage(index);
  try {
    const { fills, glyphs } = collect(mupdf, page);
    const heads = glyphs.filter(
      (glyph) => !(glyph.lead || isA(BLANK, glyph.ucs))
    );
    const blanks = glyphs.filter(
      (glyph) => !glyph.lead && isA(BLANK, glyph.ucs)
    );
    if (heads.length === 0) {
      return { hidden: [], letters: 0, lies: 0, probes: [], stuck: 0 };
    }
    const toPdf = mupdf.Matrix.invert(page.getTransform());
    const opened = asOpened(mupdf, source, index);
    const verdicts = new Map();
    const lying = new Set();
    const fonts = new Map();
    for (const glyph of heads) {
      const reason = glyph.masked
        ? null
        : fileReason(mupdf, glyph, opened, toPdf);
      if (reason) {
        verdicts.set(glyph, reason);
      } else if (
        !glyph.ligature &&
        drawnAsOther(glyph.font, glyph.gid, glyph.ucs, fonts)
      ) {
        lying.add(glyph);
      }
    }
    const tested = heads.filter(
      (glyph) => !(glyph.masked || verdicts.has(glyph))
    );
    if (tested.length > 0) {
      const unjudged = heads.filter((glyph) => !verdicts.has(glyph));
      pixelTier(
        mupdf,
        { bytes, fills, index, page },
        inTheWay(heads, unjudged, blanks),
        tested,
        verdicts
      );
    }
    for (const glyph of verdicts.keys()) {
      lying.delete(glyph);
    }
    keepShown(heads, verdicts, lying);
    const echoes = echoesOf(verdicts);
    return {
      hidden: hiddenLines(glyphs, verdicts, echoes),
      letters: glyphs.filter(
        (glyph) => !verdicts.has(glyph.lead ?? glyph) && isA(LETTER, glyph.ucs)
      ).length,
      lies: lying.size,
      ...removal(heads, verdicts, echoes, blanks),
    };
  } finally {
    page.destroy();
  }
}

/**
 * Whether renders `a` and `b` differ by SHOWN or more on a channel of some
 * pixel that no box of `exclude` (page space) touches. Renders of different
 * frames differ.
 */
function differsOutside(a, b, exclude) {
  if (
    a.width !== b.width ||
    a.height !== b.height ||
    a.x !== b.x ||
    a.y !== b.y
  ) {
    return true;
  }
  const leftOut = new Uint8Array(a.width * a.height);
  for (const box of exclude) {
    const span = pixelSpan(a, box);
    if (span) {
      const [x0, y0, x1, y1] = span;
      for (let y = y0; y < y1; y += 1) {
        leftOut.fill(1, y * a.width + x0, y * a.width + x1);
      }
    }
  }
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const at = y * a.stride + x * a.channels;
      for (let i = at; i < at + a.channels; i += 1) {
        if (
          Math.abs(a.pixels[i] - b.pixels[i]) >= SHOWN &&
          !leftOut[y * a.width + x]
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * The page numbers, of `pages`, each `{ index, exclude }`, whose page
 * `index` drawn at VISIBLE_DPI differs between the files `before` and
 * `after` outside every box of `exclude` (`differsOutside`): a removal that
 * moved what a reader sees.
 */
export function movedPages(mupdf, before, after, pages) {
  const docs = [openPdf(mupdf, before), openPdf(mupdf, after)];
  const render = (doc, index) => {
    const page = doc.loadPage(index);
    try {
      return pixelsOf(mupdf, page);
    } finally {
      page.destroy();
    }
  };
  try {
    return pages.flatMap(({ exclude, index }) =>
      differsOutside(render(docs[0], index), render(docs[1], index), exclude)
        ? [index + 1]
        : []
    );
  } finally {
    for (const doc of docs) {
      doc.destroy();
    }
  }
}

/**
 * The glyphs page `index` of `doc` draws, in drawing order, less the blanks
 * and a ligature's next letters, which share its head's glyph.
 */
function lettersOf(mupdf, doc, index) {
  const page = doc.loadPage(index);
  try {
    return collect(mupdf, page).glyphs.filter(
      (glyph) => !(glyph.lead || isA(BLANK, glyph.ucs))
    );
  } finally {
    page.destroy();
  }
}

/** Whether glyphs `a` and `b` are one letter at one spot, within MOVED_SPOT. */
const sameLetter = (a, b) =>
  a.ucs === b.ucs &&
  a.gid === b.gid &&
  Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1]) <=
    MOVED_SPOT;

/**
 * Whether a redaction moved or lost a letter on page `index`: `before` is
 * the file it redacted and `after` its output, both open, and `areas` the
 * boxes, in page space, it removed text under. Each glyph `after` draws, in
 * drawing order, is matched with the next glyph of `before` of the same
 * character and glyph ID at the same spot; each `before` glyph passed over
 * on the way, or left over at the end, must touch an area, as a removed one
 * does. Any other is a letter moved or lost: MuPDF, removing glyphs partway
 * into a TJ string, glyphs of a Tj that more letters of their word follow,
 * or a space of a Tj on its own, drops the first one's width, so the rest
 * of the line moves left by it. Blanks are not compared.
 */
export function movedLetters(mupdf, before, after, index, areas) {
  const was = lettersOf(mupdf, before, index);
  const reached = (glyph) => areas.some((box) => touches(glyph.box, box));
  let next = 0;
  for (const glyph of lettersOf(mupdf, after, index)) {
    while (next < was.length && !sameLetter(was[next], glyph)) {
      if (!reached(was[next])) {
        return true;
      }
      next += 1;
    }
    if (next === was.length) {
      return true;
    }
    next += 1;
  }
  return !was.slice(next).every(reached);
}

/**
 * The page numbers, of `pages`, each `{ index, areas }`, on which the file
 * `after`, `before` redacted, draws a letter of `before` moved or lost
 * outside every box of `areas` (`movedLetters`).
 */
export function shiftedPages(mupdf, before, after, pages) {
  const opened = [];
  try {
    opened.push(openPdf(mupdf, before));
    opened.push(openPdf(mupdf, after));
    return pages.flatMap(({ areas, index }) =>
      movedLetters(mupdf, opened[0], opened[1], index, areas) ? [index + 1] : []
    );
  } finally {
    for (const doc of opened) {
      doc.destroy();
    }
  }
}
