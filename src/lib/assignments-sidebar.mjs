// The Assignments sidebar group, listed page by page and grouped by the kind
// of work each page is about. Read by `astro.config.mjs`, which renders it,
// and by `scripts/validate-sidebar.mjs`, which fails when a page under
// `src/content/docs/assignments/` is missing from it or listed twice. An
// explicit list ignores `sidebar.order`, so a new assignment page appears in
// the sidebar only once it is added here.
//
// The groups are neither the terms nor the grade categories, so an assignment
// that changes term or weight stays where it is (#753). Each page's label
// comes from its title.

/** Assignment pages by group, in sidebar order. */
const GROUPS = [
  ["Evaluations", ["project-partner-evaluation", "peer-evaluations"]],
  [
    "Working as a Team",
    [
      "bidding-survey",
      "term-startup",
      "team-charter",
      "workshop-activities",
      "sprint-notes",
      "term-retrospective",
      "project-retrospective",
    ],
  ],
  [
    "Building and Shipping",
    [
      "repo-checkpoints",
      "definition-of-shipped",
      "incident-postmortem",
      "release",
      "project-handoff",
    ],
  ],
  ["Presenting", ["defense", "demo-day", "landing-page", "expo"]],
  ["Writing and Career", ["rfc", "resume-and-intent", "career-retrospective"]],
];

const entry = (page) => ({ slug: `assignments/${page}` });

/** The Assignments group as Starlight's sidebar config takes it. */
export const assignmentsSidebar = {
  items: [
    entry("introduction"),
    ...GROUPS.map(([label, pages]) => ({
      items: pages.map(entry),
      label,
    })),
  ],
  label: "Assignments",
};
