<script>
// Redact Student Names from PDFs (#738): the roster, the PDFs read for
// names, each page reviewed, then each file redacted, read again, checked,
// and downloaded. The pipeline is src/lib/tools/redact-run.mjs, run on the
// engines in ./engines.js; the batch rules are redact-batch.mjs; the
// wording is src/data/redact-pdfs.mjs. Nothing is saved: the roster and the
// PDFs are student records, so they live in this page's memory and nowhere
// else, and a step restored without its files behind it would mislead.
// State is held raw and replaced whole, so what goes to a worker is plain
// data a worker can take.
import { tick } from "svelte";
import {
  filesText,
  finishText,
  reviewText,
  rosterText,
  stepsLabel,
} from "../../../data/redact-pdfs.mjs";
import { NO_FILE } from "../../../data/tools-text.mjs";
import { download } from "../../../lib/tools/download.mjs";
import {
  blockReasons,
  hiddenTextOf,
  initialReview,
  mappingCsv,
  readingOrder,
  redactedName,
  reviewCounts,
  takeFiles,
  textSource,
  zipFiles,
} from "../../../lib/tools/redact-batch.mjs";
import {
  buildTerms,
  parseRedactRoster,
} from "../../../lib/tools/redact-roster.mjs";
import {
  analyzeFile,
  finishReviewed,
  foundBoxes,
  MAX_ROUNDS,
  planFile,
} from "../../../lib/tools/redact-run.mjs";
import Button from "../ui/Button.svelte";
import Callout from "../ui/Callout.svelte";
import Checkbox from "../ui/Checkbox.svelte";
import Field from "../ui/Field.svelte";
import FileDrop from "../ui/FileDrop.svelte";
import Step from "../ui/Step.svelte";
import Stepper from "../ui/Stepper.svelte";
import { PageSteps } from "../ui/saved.svelte.js";
import { startEngines } from "./engines.js";
import PageReview from "./PageReview.svelte";

let { assets } = $props();

/** The resolution the review draws pages at. */
const REVIEW_DPI = 100;

const STEPS = ["roster", "files", "review", "finish"];

/** A value held in memory only, in the shape PageSteps saves through. */
class Memory {
  value = $state.raw();
  constructor(value) {
    this.value = value;
  }
  set(value) {
    this.value = value;
  }
}
const steps = new PageSteps(
  { saved: (_key, initial) => new Memory(initial) },
  "steps",
  STEPS
);

/** `{ name, columns, people }` once read, `{ name, error }` when not. */
let roster = $state.raw(null);
let extraText = $state.raw("");
let keepText = $state.raw("");

/**
 * The PDFs: `{ id, file, state, analysis, review, error, result, redacted }`.
 * `state` is "added", "reading", "read", or "failed"; `result` is
 * finishReviewed's, and `redacted` the name a clean file ships under.
 */
let files = $state.raw([]);
let skipped = $state.raw([]);
/** Which file's review is open, by id. */
let opened = $state.raw({});
/** Each read file's pages drawn for review: `{ src, view }` a page. */
let images = $state.raw({});
/** Each file's redacted preview, when shown: `{ src }` a page, or [] while it is made. */
let previews = $state.raw({});

let busy = $state.raw("");
/** Whether the files only OCR read stay out of the downloads. */
let skipOcr = $state.raw(false);
let progress = $state.raw("");
let engineError = $state.raw("");

let engines = null;
/** The files whose pages are being drawn, so a page is drawn once. */
const drawing = new Set();
/** Bumped to drop what a run still finishes after its input changed. */
let run = 0;

const terms = $derived(
  roster?.people ? buildTerms(roster.people, extraText, keepText) : null
);

const readFiles = $derived(files.filter((f) => f.state === "read"));
const failedFiles = $derived(files.filter((f) => f.state === "failed"));
const cleanFiles = $derived(readFiles.filter((f) => f.result?.bytes));
const blockedFiles = $derived(
  readFiles.filter((f) => f.result && !f.result.bytes)
);
const toFinish = $derived(readFiles.filter((f) => !f.result));
const drawnCount = $derived(
  readFiles.reduce(
    (sum, f) => sum + reviewCounts(f.analysis, f.review).drawn,
    0
  )
);

const ready = $derived({
  files:
    readFiles.length > 0 &&
    !files.some((f) => f.state === "added" || f.state === "reading"),
  review: true,
  roster: Boolean(roster?.people?.length),
  finish: cleanFiles.length > 0 && toFinish.length === 0 && busy === "",
});

const summaries = $derived({
  files: filesText.summary({
    failed: failedFiles.length,
    read: readFiles.length,
  }),
  finish: finishText.summary({
    blocked: blockedFiles.length,
    clean: cleanFiles.length,
  }),
  review: reviewText.summary({ drawn: drawnCount, files: readFiles.length }),
  roster: rosterText.summary({
    file: roster?.name ?? NO_FILE,
    people: roster?.people?.length ?? 0,
  }),
});

/** Replaces file `id`'s entry with `patch` laid over it. */
function update(id, patch) {
  files = files.map((f) => (f.id === id ? { ...f, ...patch } : f));
}

/** Frees the images drawn for `pages`. */
function revoke(pages = []) {
  for (const page of pages) {
    if (page.src) {
      URL.revokeObjectURL(page.src);
    }
  }
}

/** Frees the page images and previews drawn for the files `ids`. */
function forget(ids) {
  for (const id of ids) {
    revoke(images[id]);
    revoke(previews[id]);
  }
  const keep = (map) =>
    Object.fromEntries(Object.entries(map).filter(([id]) => !ids.includes(id)));
  images = keep(images);
  previews = keep(previews);
}

/** The words changed: every file goes back to unread, and any run stops counting. */
function wordsChanged() {
  run += 1;
  busy = "";
  progress = "";
  forget(files.map((f) => f.id));
  files = files.map(({ file, id }) => ({ file, id, state: "added" }));
}

function takeRoster({ name, text }) {
  try {
    roster = { name, ...parseRedactRoster(text) };
  } catch (error) {
    roster = { error: error.message, name };
  }
  wordsChanged();
}

function addFiles(picked) {
  const { added, skipped: refused } = takeFiles(files, picked);
  skipped = refused;
  files = [
    ...files,
    ...added.map((file) => ({
      file,
      id: crypto.randomUUID(),
      state: "added",
    })),
  ];
}

function removeFile(id) {
  forget([id]);
  files = files.filter((f) => f.id !== id);
}

async function ensureEngines() {
  if (!engines) {
    progress = filesText.loading;
    engines = await startEngines(assets);
  }
  return engines;
}

/** One file read and searched. */
async function readOne(entry, services, words, at) {
  const bytes = new Uint8Array(await entry.file.arrayBuffer());
  return analyzeFile(services, bytes, words, engines.dictionary, at);
}

/** The progress callback for file `n` of `of` in the reading run `mine`. */
const readProgress = (mine, entry, n, of) => (index, pages) => {
  if (mine === run) {
    progress = filesText.progress({
      at: Math.min(index + 1, pages),
      file: entry.file.name,
      n,
      of,
      pages,
    });
  }
};

async function findNames() {
  run += 1;
  const mine = run;
  const pending = files.filter((f) => f.state === "added");
  const words = terms;
  busy = "find";
  engineError = "";
  try {
    await ensureEngines();
  } catch (error) {
    engineError = filesText.engineError(error.message);
    busy = "";
    progress = "";
    return;
  }
  const services = engines.services(words);
  for (const [i, entry] of pending.entries()) {
    if (mine !== run) {
      return;
    }
    update(entry.id, { state: "reading" });
    const at = readProgress(mine, entry, i + 1, pending.length);
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one file at a time, through the same OCR workers.
      const analysis = await readOne(entry, services, words, at);
      if (mine === run) {
        update(entry.id, {
          analysis,
          review: initialReview(analysis),
          state: "read",
        });
      }
    } catch (error) {
      if (mine === run) {
        update(entry.id, {
          error: { code: error.code, message: error.message },
          state: "failed",
        });
      }
    }
  }
  if (mine === run) {
    busy = "";
    progress = "";
  }
}

/** Draws each page of `bytes` for the review, at REVIEW_DPI. */
async function drawPages(bytes) {
  const key = crypto.randomUUID();
  const count = await engines.mu.open(key, bytes);
  const pages = [];
  try {
    for (let index = 0; index < count; index += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: the worker draws one page at a time anyway.
      const r = await engines.mu.render(key, index, REVIEW_DPI);
      pages.push({
        src: URL.createObjectURL(new Blob([r.png], { type: "image/png" })),
        view: [
          r.x / r.scale,
          r.y / r.scale,
          r.width / r.scale,
          r.height / r.scale,
        ],
      });
    }
  } finally {
    await engines.mu.close(key);
  }
  return pages;
}

async function openReview(entry, open) {
  opened = { ...opened, [entry.id]: open };
  if (open && !images[entry.id] && !drawing.has(entry.id)) {
    drawing.add(entry.id);
    try {
      const pages = await drawPages(entry.analysis.normalized);
      if (
        files.some((f) => f.id === entry.id && f.analysis === entry.analysis)
      ) {
        images = { ...images, [entry.id]: pages };
      } else {
        revoke(pages);
      }
    } finally {
      drawing.delete(entry.id);
    }
  }
}

/** Redacts `id` as reviewed and draws the result, while the preview is open. */
async function refreshPreview(id) {
  const entry = files.find((f) => f.id === id);
  if (!(entry && previews[id])) {
    return;
  }
  revoke(previews[id]);
  previews = { ...previews, [id]: [] };
  const { review } = entry;
  const bytes = await engines.mu.redact(
    entry.analysis.normalized,
    planFile(entry.analysis, review),
    { blackBoxes: true }
  );
  const pages = await drawPages(bytes);
  const now = files.find((f) => f.id === id);
  if (previews[id] && now?.review === review) {
    previews = { ...previews, [id]: pages };
  } else {
    revoke(pages);
  }
}

function togglePreview(id) {
  if (previews[id]) {
    revoke(previews[id]);
    const { [id]: _gone, ...rest } = previews;
    previews = rest;
  } else {
    previews = { ...previews, [id]: [] };
    refreshPreview(id);
  }
}

/** Changes page `index` of file `id` as the reviewer chose; its result no longer holds. */
function changePage(id, index, patch) {
  const entry = files.find((f) => f.id === id);
  update(id, {
    redacted: null,
    result: null,
    review: entry.review.map((page, i) =>
      i === index ? { ...page, ...patch } : page
    ),
  });
  refreshPreview(id);
}

/** The progress callback for file `n` of `of` in the redacting run `mine`. */
const finishProgress = (mine, entry, n, of) => (step) => {
  if (mine === run) {
    progress = finishText.progress({ ...step, file: entry.file.name, n, of });
  }
};

async function redactAll() {
  run += 1;
  const mine = run;
  const pending = files.filter((f) => f.state === "read" && !f.result);
  const words = terms;
  busy = "finish";
  const services = engines.services(words);
  for (const [i, entry] of pending.entries()) {
    if (mine !== run) {
      return;
    }
    progress = finishText.progress({
      file: entry.file.name,
      n: i + 1,
      of: pending.length,
    });
    let result;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one file at a time, through the same OCR workers.
      result = await finishReviewed(
        services,
        entry.analysis,
        entry.review,
        words,
        engines.dictionary,
        finishProgress(mine, entry, i + 1, pending.length)
      );
    } catch (error) {
      result = {
        bytes: null,
        hiddenLeft: [],
        hits: [],
        leftovers: [],
        moved: [],
        problems: [],
        rebuilt: [],
        review: entry.review,
        stopped: error.message,
        unreachable: [],
      };
    }
    const now = files.find((f) => f.id === entry.id);
    if (mine === run && now?.review === entry.review) {
      update(entry.id, {
        redacted: result.bytes
          ? redactedName(
              () => crypto.randomUUID(),
              textSource(entry.analysis, result.review)
            )
          : null,
        result,
        review: result.review,
      });
      if (result.review !== entry.review) {
        refreshPreview(entry.id);
      }
    }
  }
  if (mine === run) {
    busy = "";
    progress = "";
  }
}

/** Opens the review on page `number` of file `id`. */
async function reviewPage(id, number) {
  steps.props("review", ready).onedit();
  await tick();
  const details = document.querySelector(`#${CSS.escape(`file-${id}`)}`);
  if (details) {
    details.open = true;
  }
  const entry = files.find((f) => f.id === id);
  const drawn = openReview(entry, true);
  await tick();
  document.querySelector(`#${CSS.escape(`page-${id}-${number}`)}`)?.focus();
  await drawn;
}

/** The clean files only OCR read (`textSource`). */
const ocrFiles = $derived(
  cleanFiles.filter((f) => textSource(f.analysis, f.review) === "ocr")
);
const shipped = $derived(
  cleanFiles
    .filter((f) => !(skipOcr && ocrFiles.includes(f)))
    .map((f) => ({
      bytes: f.result.bytes,
      hidden: hiddenTextOf(f.analysis, f.review),
      original: f.file.name,
      redacted: f.redacted,
      source: textSource(f.analysis, f.review),
    }))
);
</script>

<Stepper label={stepsLabel}>
  <Step
    {...steps.props("roster", ready)}
    title={rosterText.title}
    summary={summaries.roster}
    waiting={rosterText.waiting}
    usedIn={rosterText.usedIn}
  >
    {#snippet source()}
      <p>{rosterText.lead}</p>
      <div class="not-content form">
        <FileDrop
          label={rosterText.drop}
          fileName={roster?.name ?? ""}
          onfile={takeRoster}
        />
        <Field label={rosterText.extra.label} help={rosterText.extra.help}>
          {#snippet children({ describedby, id })}
            <textarea
              {id}
              rows="3"
              aria-describedby={describedby}
              value={extraText}
              onchange={(event) => {
                extraText = event.currentTarget.value;
                wordsChanged();
              }}
            ></textarea>
          {/snippet}
        </Field>
        <Field label={rosterText.keep.label} help={rosterText.keep.help}>
          {#snippet children({ describedby, id })}
            <textarea
              {id}
              rows="2"
              aria-describedby={describedby}
              value={keepText}
              onchange={(event) => {
                keepText = event.currentTarget.value;
                wordsChanged();
              }}
            ></textarea>
          {/snippet}
        </Field>
      </div>
      {#if files.length > 0}<p class="note">{rosterText.changed}</p>{/if}
    {/snippet}
    {#snippet preview()}
      {#if roster?.error}
        <Callout title={rosterText.drop} variant="danger">{roster.error}</Callout>
      {:else if roster && terms}
        <p>{rosterText.columns(roster.columns)}</p>
        <p>{rosterText.counts({ people: roster.people.length, terms: terms.count })}</p>
        <ul>
          {#each rosterText.cautions as caution (caution)}<li>{caution}</li>{/each}
        </ul>
      {/if}
    {/snippet}
  </Step>

  <Step
    {...steps.props("files", ready)}
    title={filesText.title}
    summary={summaries.files}
    waiting={filesText.waiting}
    usedIn={filesText.usedIn}
  >
    {#snippet source()}
      <p>{filesText.lead}</p>
      <div class="not-content">
        <FileDrop
          accept=".pdf,application/pdf"
          label={filesText.drop}
          multiple
          onfiles={addFiles}
        />
        {#if skipped.length > 0}
          <p class="note" role="status">{filesText.skipped(skipped)}</p>
        {/if}
      </div>
    {/snippet}
    {#snippet preview()}
      {#if files.length > 0}
        <ul class="files not-content">
          {#each files as entry (entry.id)}
            <li>
              <span class="name">{entry.file.name}</span>
              <span class="status">
                {#if entry.state === "read"}
                  {filesText.read({
                    found: reviewCounts(entry.analysis, entry.review).found,
                    pages: entry.analysis.pages.length,
                    rebuild: entry.analysis.pages.filter((p) => p.rebuildByDefault).length,
                  })}
                {:else if entry.state === "failed"}
                  {filesText.error(entry.error.code, entry.error.message)}
                {:else if entry.state === "added"}
                  {filesText.pending}
                {/if}
              </span>
              <Button
                variant="link"
                disabled={busy !== ""}
                onclick={() => removeFile(entry.id)}
              >
                {filesText.remove(entry.file.name)}
              </Button>
            </li>
          {/each}
        </ul>
        <p class="not-content run">
          <Button
            disabled={busy !== "" || !terms || !files.some((f) => f.state === "added")}
            onclick={findNames}
          >
            {filesText.find}
          </Button>
        </p>
        {#if progress && busy === "find"}<p role="status">{progress}</p>{/if}
        {#if engineError}
          <Callout title={filesText.title} variant="danger">{engineError}</Callout>
        {/if}
      {/if}
    {/snippet}
  </Step>

  <Step
    {...steps.props("review", ready)}
    title={reviewText.title}
    summary={summaries.review}
  >
    {#snippet source()}
      <p>{reviewText.lead}</p>
      <p>{reviewText.draw}</p>
    {/snippet}
    {#snippet preview()}
      {#each readFiles as entry (entry.id)}
        <details
          class="file"
          id="file-{entry.id}"
          ontoggle={(event) => openReview(entry, event.currentTarget.open)}
        >
          <summary>
            {reviewText.file({
              ...reviewCounts(entry.analysis, entry.review),
              name: entry.file.name,
              pages: entry.analysis.pages.length,
            })}
          </summary>
          {#if opened[entry.id]}
            <p class="not-content">
              <Button variant="secondary" onclick={() => togglePreview(entry.id)}>
                {previews[entry.id] ? reviewText.hidePreview : reviewText.showPreview}
              </Button>
            </p>
            {#each entry.analysis.pages as page, index}
              <PageReview
                id="page-{entry.id}-{index + 1}"
                number={index + 1}
                image={images[entry.id]?.[index] ?? null}
                preview={previews[entry.id] ? (previews[entry.id][index] ?? {}) : null}
                found={foundBoxes(page, entry.review[index].rebuild)}
                drawn={entry.review[index].drawn}
                hidden={readingOrder(page.hidden)}
                lies={page.lies}
                matches={page.matches}
                rebuild={entry.review[index].rebuild}
                stuck={page.stuck}
                onchange={(patch) => changePage(entry.id, index, patch)}
              />
            {/each}
          {/if}
        </details>
      {/each}
    {/snippet}
  </Step>

  <Step
    {...steps.props("finish", ready)}
    title={finishText.title}
    summary={summaries.finish}
    waiting={finishText.waiting}
  >
    {#snippet source()}
      <p>{finishText.lead(MAX_ROUNDS)}</p>
      <Callout title={finishText.changesTitle}>{finishText.changes}</Callout>
      <p class="not-content run">
        <Button
          disabled={busy !== "" || toFinish.length === 0}
          onclick={redactAll}
        >
          {toFinish.length > 0 && toFinish.length < readFiles.length
            ? finishText.runChanged
            : finishText.run}
        </Button>
      </p>
      {#if progress && busy === "finish"}<p role="status">{progress}</p>{/if}
    {/snippet}
    {#snippet preview()}
      <ul class="files not-content">
        {#each readFiles as entry (entry.id)}
          <li>
            <span class="name">{entry.file.name}</span>
            <span class="status">
              {#if !entry.result}
                {finishText.pending}
              {:else if entry.result.bytes}
                {finishText.clean}: {entry.redacted}
              {:else}
                <strong>{finishText.blocked}</strong>
              {/if}
              {#if entry.result?.rebuilt.length > 0}
                {finishText.rebuilt(entry.result.rebuilt)}
              {/if}
            </span>
            {#if entry.result && !entry.result.bytes}
              <ul class="reasons">
                {#if entry.result.stopped}
                  <li>{finishText.failed(entry.result.stopped)}</li>
                {/if}
                {#each blockReasons(entry.result) as item}
                  <li>
                    {finishText.reason(item, MAX_ROUNDS)}
                    {#if item.page > 0}
                      <Button variant="link" onclick={() => reviewPage(entry.id, item.page)}>
                        {finishText.review(item.page)}
                      </Button>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
      {#if blockedFiles.length > 0}
        <Callout title={finishText.blocked} variant="caution">
          {finishText.blockedNote(blockedFiles.length)}
        </Callout>
      {/if}
    {/snippet}
    {#snippet destination()}
      {#if ocrFiles.length > 0}
        <p class="not-content">
          <Checkbox
            checked={skipOcr}
            onchange={(event) => {
              skipOcr = event.currentTarget.checked;
            }}
          >
            {finishText.skipOcr(ocrFiles.length)}
          </Checkbox>
        </p>
      {/if}
      <p class="not-content downloads">
        <Button
          disabled={shipped.length === 0}
          onclick={() =>
            download(finishText.zipFile, zipFiles(shipped), "application/zip")}
        >
          {finishText.zip(shipped.length)}
        </Button>
        <Button
          variant="secondary"
          disabled={shipped.length === 0}
          onclick={() => download(finishText.mappingFile, mappingCsv(shipped))}
        >
          {finishText.mapping}
        </Button>
      </p>
      <p>{finishText.mappingWarning}</p>
      <p>{finishText.textColumn}</p>
      <p>{finishText.hiddenColumn}</p>
    {/snippet}
  </Step>
</Stepper>

<style>
  .form {
    display: grid;
    gap: 1rem;
  }
  textarea {
    width: 100%;
    max-width: 28rem;
    padding: 0.35rem 0.6rem;
    border: 1px solid var(--sl-color-gray-4);
    border-radius: 0.25rem;
    background: var(--sl-color-bg);
    color: var(--sl-color-white);
    font: inherit;
  }
  textarea:focus-visible {
    outline: 2px solid var(--sl-color-text-accent);
    outline-offset: 1px;
  }
  .files {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .files > li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.75rem;
  }
  .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .status {
    color: var(--sl-color-gray-2);
    font-size: var(--sl-text-sm);
  }
  .reasons {
    flex-basis: 100%;
    margin: 0.25rem 0 0;
    font-size: var(--sl-text-sm);
  }
  .run,
  .downloads {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 1rem;
  }
  .note {
    margin: 0.5rem 0 0;
    font-size: var(--sl-text-sm);
    color: var(--sl-color-gray-2);
  }
  .file {
    margin-top: 1rem;
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--sl-color-hairline-light);
    border-radius: 0.375rem;
  }
  .file summary {
    cursor: pointer;
    font-weight: 600;
  }
</style>
