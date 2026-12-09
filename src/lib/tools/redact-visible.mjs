// Text no reader sees, for the PDF redaction tool (#738), on the MuPDF
// side. A device that only collects records each glyph a page draws: a
// JavaScript device that forwards to a draw device renders soft masks wrong,
// so this one never draws. The file tier then judges each glyph by what the
// file says of it: its render mode, its alpha, its size, whether the file as
// it opens draws it at all, and whether it lies inside the crop.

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
/** How far, in points, twins' origins, box edges, and sizes may differ. */
const TWIN_SPOT = 0.01;
/** A gap between two glyphs wider than this, in em, is a space. */
const SPACE_GAP = 0.25;
/** The highest character code that is a space or a control: never counted. */
const SPACE = 0x20;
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
  if (own <= 0 || own === gid || font.encodeCharacter(NO_MAP) === NO_MAP) {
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
 * Everything on `page` the tiers read, in drawing order: `glyphs`, each
 * glyph drawn, spaces included, and `fills`, the box and order of each
 * path, image, or shading filled. A glyph's `run` numbers its device call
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
    fills.push({ box, order });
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
      fill(mupdf.Rect.transform(shade.getBounds(), ctm)),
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
 * Page `index` of `source`, the file as it opens, in PDF space: `drawn`,
 * whether it draws a glyph of one character and glyph ID at a spot, and
 * `crop`, its crop box.
 */
function asOpened(mupdf, source, index) {
  const page = source.loadPage(index);
  try {
    const toPdf = mupdf.Matrix.invert(page.getTransform());
    const spots = new Map();
    for (const glyph of collect(mupdf, page).glyphs) {
      if (!glyph.lead) {
        addTo(
          spots,
          `${glyph.ucs} ${glyph.gid}`,
          apply(toPdf, ...glyph.origin)
        );
      }
    }
    const drawn = (ucs, gid, [x, y]) =>
      (spots.get(`${ucs} ${gid}`) ?? []).some(
        ([sx, sy]) => Math.hypot(sx - x, sy - y) <= SAME_SPOT
      );
    return { crop: mupdf.Rect.transform(page.getBounds(), toPdf), drawn };
  } finally {
    page.destroy();
  }
}

/**
 * Why the file hides `glyph`, or null: drawn invisible (render mode 3),
 * fully transparent, under FLOOR, not drawn by the file as it opens (in a
 * layer that is off), or wholly outside the source's crop box. `opened` is
 * `asOpened`'s, and `toPdf` maps the page into PDF space.
 */
function fileReason(mupdf, glyph, opened, toPdf) {
  if (glyph.kind === "ignore") {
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
 * The removal of the hidden glyphs in `verdicts`, once every verdict is in:
 * `probes`, one per hidden glyph that a probe clear of every glyph of
 * `heads` that shows can take, and `stuck`, how many have none. A hidden
 * glyph never blocks another's probe, since both go. One in `echoes` goes
 * with its twin's probe.
 */
function removal(heads, verdicts, echoes) {
  const shown = heads.filter((glyph) => !verdicts.has(glyph));
  const probes = [];
  let stuck = 0;
  for (const glyph of verdicts.keys()) {
    if (!echoes.has(glyph)) {
      const probe = probeFor(glyph, shown);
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

/**
 * The hidden glyphs of `glyphs` as lines, in drawing order: glyphs one
 * after another with one reason, on one baseline, join one line, with a
 * space where a space glyph sat between them or they are more than a
 * quarter em apart. A glyph that shows ends the line; one in `echoes`, a
 * hidden glyph's twin, is passed over.
 */
function hiddenLines(glyphs, verdicts, echoes) {
  const lines = [];
  let line = null;
  let last = null;
  let spaced = false;
  for (const glyph of glyphs) {
    if (glyph.ucs <= SPACE) {
      spaced = true;
      continue;
    }
    if (echoes.has(glyph.lead ?? glyph)) {
      continue;
    }
    const reason = verdicts.get(glyph.lead ?? glyph);
    const letter = String.fromCodePoint(glyph.ucs);
    if (!reason) {
      line = null;
    } else if (line?.reason === reason && onBaseline(last, glyph)) {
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
 * PDFDocuments. Each glyph is judged by the file: drawn invisible, fully
 * transparent, under FLOOR, in a layer that is off when the file opens,
 * or wholly outside the source's crop box. A glyph inside a soft mask or
 * tiling pattern counts as shown.
 *
 * `hidden` lists the hidden text as lines, `{ text, box, reason }`, in
 * drawing order, `box` in page space (as `readPage` quads and Redact
 * annotations are). `probes` holds one box per hidden glyph that a
 * text-only redaction can take with no glyph that shows (`removal`), and
 * `stuck` counts the hidden glyphs with none; a show drawn twice (`twins`)
 * is one glyph. `lies` counts glyphs drawn as another letter
 * (`drawnAsOther`), which a page rebuilt as text replaces.
 */
export function hiddenText(mupdf, { source, doc }, index) {
  const page = doc.loadPage(index);
  try {
    const { glyphs } = collect(mupdf, page);
    const heads = glyphs.filter((glyph) => !glyph.lead && glyph.ucs > SPACE);
    if (heads.length === 0) {
      return { hidden: [], lies: 0, probes: [], stuck: 0 };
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
    keepShown(heads, verdicts, lying);
    const echoes = echoesOf(verdicts);
    return {
      hidden: hiddenLines(glyphs, verdicts, echoes),
      lies: lying.size,
      ...removal(heads, verdicts, echoes),
    };
  } finally {
    page.destroy();
  }
}
