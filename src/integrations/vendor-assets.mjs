// Serves the PDF redaction tool's third-party runtime files (#738) from the
// site itself, so the tool's page asks no other origin for anything: MuPDF
// and its WebAssembly, the Tesseract worker, core, and English model, the
// pdf.js worker with its character maps, standard fonts, color profiles,
// and image decoders, and the SCOWL
// notice the word list carries. Each file keeps its package and version in
// its path, /vendor/<package>@<version>/<file>, so a new version is a new
// URL. The build copies the files into the output; the dev server serves
// the same list and nothing else.

import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

// From the project root, where Astro runs: the tool's page calls
// redactAssets() from a bundled chunk, so this file's own URL is no guide.
const MODULES = join(process.cwd(), "node_modules");

/**
 * Each package's files, relative to the package: a file, or a directory
 * whose files are all served. A file is served under its own path, or
 * under `as` when the entry is `[path, as]`.
 */
const PACKAGES = {
  "@tesseract.js-data/eng": ["4.0.0_best_int/eng.traineddata.gz"],
  mupdf: ["dist/mupdf.js", "dist/mupdf-wasm.js", "dist/mupdf-wasm.wasm"],
  "pdfjs-dist": [
    "build/pdf.worker.min.mjs",
    "cmaps/",
    "iccs/",
    "standard_fonts/",
    "wasm/",
  ],
  "tesseract.js": ["dist/worker.min.js"],
  "tesseract.js-core": [
    "tesseract-core-lstm.wasm.js",
    "tesseract-core-relaxedsimd-lstm.wasm.js",
    "tesseract-core-simd-lstm.wasm.js",
  ],
  "wordlist-english": [["Copyright", "Copyright.txt"]],
};

const TYPES = {
  ".bcmap": "application/octet-stream",
  ".icc": "application/vnd.iccprofile",
  ".gz": "application/gzip",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

const version = (name) =>
  JSON.parse(readFileSync(join(MODULES, name, "package.json"), "utf8")).version;

/** Each package's URL prefix: `/vendor/<package>@<version>/`. */
export const vendorBase = (name) => `/vendor/${name}@${version(name)}/`;

/** Every served file: its URL and the file on disk. */
function servedFiles() {
  const files = [];
  for (const [name, entries] of Object.entries(PACKAGES)) {
    const base = vendorBase(name);
    for (const entry of entries) {
      const [path, as] = Array.isArray(entry) ? entry : [entry, entry];
      const names = path.endsWith("/")
        ? readdirSync(join(MODULES, name, path)).map((file) => path + file)
        : [path];
      for (const file of names) {
        files.push({
          disk: join(MODULES, name, file),
          url: base + (file === path ? as : file),
        });
      }
    }
  }
  return files;
}

/**
 * The URLs the redaction tool's page hands its code: pdf.js's directories
 * end in a slash, as pdf.js expects, and Tesseract's in none, as
 * Tesseract.js expects.
 */
export function redactAssets() {
  const tesseract = vendorBase("tesseract.js");
  const core = vendorBase("tesseract.js-core");
  const pdfjs = vendorBase("pdfjs-dist");
  return {
    mupdf: `${vendorBase("mupdf")}dist/mupdf.js`,
    pdfjsCMaps: `${pdfjs}cmaps/`,
    pdfjsFonts: `${pdfjs}standard_fonts/`,
    pdfjsIccs: `${pdfjs}iccs/`,
    pdfjsWasm: `${pdfjs}wasm/`,
    pdfjsWorker: `${pdfjs}build/pdf.worker.min.mjs`,
    scowlNotice: `${vendorBase("wordlist-english")}Copyright.txt`,
    tesseractCore: core.slice(0, -1),
    tesseractLang: `${vendorBase("@tesseract.js-data/eng")}4.0.0_best_int`,
    tesseractWorker: `${tesseract}dist/worker.min.js`,
  };
}

/** The Astro integration that copies the files at build and serves them in dev. */
export default function vendorAssets() {
  return {
    hooks: {
      "astro:build:done": ({ dir }) => {
        const out = fileURLToPath(dir);
        for (const { disk, url } of servedFiles()) {
          const target = join(out, url);
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(disk, target);
        }
      },
      "astro:server:setup": ({ server }) => {
        const byUrl = new Map(servedFiles().map((f) => [f.url, f.disk]));
        server.middlewares.use((request, response, next) => {
          const path = decodeURIComponent(
            (request.url ?? "").split("?")[0] ?? ""
          );
          const disk = byUrl.get(path);
          if (!disk) {
            next();
            return;
          }
          const type = TYPES[extname(path)] ?? "application/octet-stream";
          response.setHeader("Content-Type", type);
          response.end(readFileSync(disk));
        });
      },
    },
    name: "vendor-assets",
  };
}
