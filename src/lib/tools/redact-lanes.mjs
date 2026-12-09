// The redaction tool's OCR lanes (#738): how many pages OCR reads at once,
// and the pool that gives each read a free lane. A lane is a set of
// workers, one a reading, that src/components/tools/redact/ocr.js starts.

/** The most lanes, since each lane's workers hold memory of their own. */
export const MAX_LANES = 3;

/**
 * How many lanes a machine with `cores` cores runs, each lane `workers`
 * workers that keep a core busy while they read. OCR is nearly all of a
 * file's time, so the lanes take every core, from 1 to MAX_LANES.
 */
export const laneCount = (cores = 1, workers = 1) =>
  Math.min(MAX_LANES, Math.max(1, Math.floor(cores / workers)));

/**
 * A pool of `lanes`. `withLane(read)` waits for a free lane, resolves or
 * rejects as `read(lane)` does, and gives the lane back once that settles,
 * to the read that has waited longest.
 */
export function lanePool(lanes) {
  const free = [...lanes];
  const waiting = [];
  return {
    async withLane(read) {
      const lane =
        free.pop() ?? (await new Promise((resolve) => waiting.push(resolve)));
      try {
        return await read(lane);
      } finally {
        const next = waiting.shift();
        if (next) {
          next(lane);
        } else {
          free.push(lane);
        }
      }
    },
  };
}
