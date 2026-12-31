// What an activity's badge line is made of: the effort scale, a heading's
// anchor, and the workshop an activity runs in. Shared by
// `src/components/ActivityMeta.astro`, which renders the line, and
// `scripts/validate-activities.mjs`, which checks it.

import { WORKSHOPS } from "../data/workshops.mjs";

/** The list of the workshops, which a Workshop badge links. */
export const WORKSHOP_LIST_HREF =
  "/assignments/working-as-a-team/#workshop-activities";

/** The page whose "Reading the Badge Line" section explains the badges. */
export const LEGEND_PAGE_ID = "activities/introduction";

/** The values an activity's `effort` may take, smallest first. */
export const EFFORT_SCALE = [
  "15 min",
  "30 min",
  "1 h",
  "1 to 2 h",
  "Half day",
  "Multi-day",
  "Ongoing",
];

const SLUG_DROP_RE = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu;

/**
 * A heading's anchor, as github-slugger (and so Starlight) derives it:
 * lowercased, punctuation dropped, and each space a hyphen. Runs of hyphens
 * are kept, so "Is / Is-Not" is `is--is-not`.
 */
export function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(SLUG_DROP_RE, "")
    .replace(/ /gu, "-");
}

/** An activity's key: `page#anchor`, as `requirements#lean-canvas`. */
export const activityKey = (page, anchor) => `${page}#${anchor}`;

/** The workshop that runs the activity `key`, or undefined. */
export const workshopOf = (key) =>
  WORKSHOPS.find(({ activities }) => activities.some((a) => a.key === key));
