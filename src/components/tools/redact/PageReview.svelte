<script>
// One page in the redaction tool's review (#738): the page as it is, a box
// over each match, the boxes drawn by hand, and, when asked for, the page
// as the redaction leaves it. A kept page also lists the text no reader
// sees, which goes with no box, since nothing shows there; a rebuilt page
// lists none, as all its text is replaced. The overlay's viewBox is the
// render's own rectangle in page units (`image.view`), so every box is
// drawn, and every drawn box comes back, in page space with no conversion.
// Drawing needs a pointer; taking a drawn box out and rebuilding the page
// are buttons and a checkbox, so the keyboard reaches them.
import { reviewText as text } from "../../../data/redact-pdfs.mjs";
import Button from "../ui/Button.svelte";
import Checkbox from "../ui/Checkbox.svelte";

let {
  drawn,
  found,
  hidden,
  id,
  image,
  lies,
  matches,
  number,
  onchange,
  preview = null,
  rebuild,
  stuck,
} = $props();

/** The box being dragged out, in page space, or null. */
let sketch = $state(null);

/** The smallest box a drag makes, in points, so a click draws nothing. */
const MIN_SIDE = 3;

const words = $derived([...new Set(matches.map((m) => m.word))]);
const notes = $derived(text.notes({ lies, stuck }));

/** The box two corners span. */
const span = ([ax, ay], [bx, by]) => [
  Math.min(ax, bx),
  Math.min(ay, by),
  Math.max(ax, bx),
  Math.max(ay, by),
];

/** Drag to draw: an attachment, since a drag is a pointer gesture only. */
function drawing(svg) {
  let start = null;
  const at = (event) => {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      svg.getScreenCTM().inverse()
    );
    return [p.x, p.y];
  };
  const down = (event) => {
    if (event.button === 0) {
      start = at(event);
      svg.setPointerCapture(event.pointerId);
    }
  };
  const move = (event) => {
    if (start) {
      sketch = span(start, at(event));
    }
  };
  const up = (event) => {
    if (!start) {
      return;
    }
    const box = span(start, at(event));
    start = null;
    sketch = null;
    if (box[2] - box[0] >= MIN_SIDE && box[3] - box[1] >= MIN_SIDE) {
      onchange({ drawn: [...drawn, box] });
    }
  };
  svg.addEventListener("pointerdown", down);
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerup", up);
  svg.addEventListener("pointercancel", up);
  return () => {
    svg.removeEventListener("pointerdown", down);
    svg.removeEventListener("pointermove", move);
    svg.removeEventListener("pointerup", up);
    svg.removeEventListener("pointercancel", up);
  };
}
</script>

{#snippet rect(box, kind)}
  <rect
    class={kind}
    x={box[0]}
    y={box[1]}
    width={box[2] - box[0]}
    height={box[3] - box[1]}
  />
{/snippet}

<section class="page" id={id} tabindex="-1" aria-label={text.page(number)}>
  <h4>{text.page(number)}</h4>
  <div class={["views", { both: preview }]}>
    {#if image}
      <svg
        viewBox={image.view.join(" ")}
        role="img"
        aria-label={text.image(number)}
        {@attach drawing}
      >
        <image
          href={image.src}
          x={image.view[0]}
          y={image.view[1]}
          width={image.view[2]}
          height={image.view[3]}
        />
        {#each found as box}{@render rect(box, "found")}{/each}
        {#each drawn as box}{@render rect(box, "drawn")}{/each}
        {#if sketch}{@render rect(sketch, "drawn")}{/if}
      </svg>
    {:else}
      <p class="muted">{text.loading}</p>
    {/if}
    {#if preview}
      {#if preview.src}
        <img src={preview.src} alt={text.previewImage(number)} />
      {:else}
        <p class="muted">{text.previewLoading}</p>
      {/if}
    {/if}
  </div>
  <div class="controls not-content">
    <Checkbox
      checked={rebuild}
      onchange={(event) => onchange({ rebuild: event.currentTarget.checked })}
    >
      {text.rebuild}
    </Checkbox>
    {#if drawn.length > 0}
      <Button variant="secondary" onclick={() => onchange({ drawn: [] })}>
        {text.clearDrawn(drawn.length)}
      </Button>
      {#each drawn as _box, i}
        <Button
          variant="link"
          onclick={() => onchange({ drawn: drawn.filter((_, j) => j !== i) })}
        >
          {text.removeBox(i + 1)}
        </Button>
      {/each}
    {/if}
  </div>
  {#each notes as note (note)}<p class="words">{note}</p>{/each}
  {#if words.length > 0}
    <p class="words">
      {text.found}
      {#each words as word (word)}<code>{word}</code>{" "}{/each}
    </p>
  {:else if rebuild || hidden.length === 0}
    <p class="words muted">{text.nothingFound}</p>
  {/if}
  {#if !rebuild && hidden.length > 0}
    <p class="words">{text.hidden}</p>
    <ul class="hidden-lines">
      {#each hidden as line (line)}
        <li><code>{line.text}</code>, {text.why[line.reason]}</li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .page {
    margin-top: 1.25rem;
  }
  .page:focus-visible {
    outline: 2px solid var(--sl-color-text-accent);
    outline-offset: 4px;
  }
  h4 {
    margin: 0 0 0.5rem;
    font-size: var(--sl-text-base);
  }
  .views {
    display: grid;
    gap: 1rem;
    max-width: 40rem;
  }
  .both {
    grid-template-columns: 1fr 1fr;
    max-width: none;
  }
  svg,
  img {
    display: block;
    width: 100%;
    height: auto;
    margin: 0;
    border: 1px solid var(--sl-color-gray-5);
    background: white;
  }
  svg {
    cursor: crosshair;
    touch-action: none;
  }
  .found,
  .drawn {
    stroke-width: 1.5;
    vector-effect: non-scaling-stroke;
  }
  .found {
    fill: rgb(220 38 38 / 0.2);
    stroke: rgb(220 38 38);
  }
  .drawn {
    fill: rgb(37 99 235 / 0.2);
    stroke: rgb(37 99 235);
    stroke-dasharray: 4 2;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    margin-top: 0.5rem;
  }
  .words {
    margin: 0.5rem 0 0;
    font-size: var(--sl-text-sm);
  }
  .hidden-lines {
    margin: 0.25rem 0 0;
    font-size: var(--sl-text-sm);
  }
  .muted {
    color: var(--sl-color-gray-3);
    font-size: var(--sl-text-sm);
  }
</style>
