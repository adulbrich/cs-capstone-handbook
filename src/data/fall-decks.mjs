// What the fall decks show of the year's schedule and late rule, as they ran.
// The decks read both from handbook pages until the assignments and the
// schedule moved to Canvas (#753); this is the text they showed then. A deck
// that runs again next fall gets its facts updated by hand.

/** The late rule of a workshop submission. */
export const WORKSHOP_LATE =
  "Full credit in class or by Sunday after the class met; no late window after that.";

/**
 * The class sessions, week by week: `rows` by line label, each with a
 * sentence (`text`) or a list (`items`), as Markdown.
 */
export const FALL_WEEKS = [
  {
    rows: {
      Due: {
        items: ["[Bidding Survey](/assignments/bidding-survey/)"],
      },
      "In class": {
        text: "welcome; [project bidding](/introduction/for-students/#how-you-get-your-project-and-team) opens",
      },
    },
    week: 0,
  },
  {
    rows: {
      Due: {
        items: [
          "[Resume and Intent](/assignments/resume-and-intent/)",
          "[Email your project partner](/assignments/term-startup/#fall-week-1-introduction-email)",
        ],
      },
      "In class": {
        text: "teams announced and seated together; [Two truths and a bug](/activities/team-and-workflow/#two-truths-and-a-bug), then the [Team Charter](/assignments/team-charter/) kickoff.",
      },
      Read: {
        text: "[Shipping](/guides/shipping/), the sections your target level depends on; [Sprint: Preparing for Your First Sprint](/guides/sprint/#preparing-for-your-first-sprint); [AI Project Setup](/guides/ai-project-setup/)",
      },
    },
    week: 1,
  },
  {
    rows: {
      Due: {
        items: [
          "[Term Startup](/assignments/term-startup/)",
          "[Team Charter](/assignments/team-charter/)",
          "[Workshop Activities](/assignments/workshop-activities/)",
        ],
      },
      "In class": {
        text: "workshop, [User Story Mapping](/activities/requirements/#user-story-mapping)",
      },
      Read: {
        text: "[Working Agreement](/guides/working-agreement/), [Requirements](/guides/requirements/), [Planning and Prioritization](/guides/planning/)",
      },
    },
    week: 2,
  },
  {
    rows: {
      "In class": {
        text: "workshop, the decisions you cannot walk back and the checks that catch the rest, [Map Your Hard-to-Reverse Decisions](/activities/technical-design/#map-your-hard-to-reverse-decisions) and [Audit Your Safety Net](/activities/testing-release-and-handoff/#audit-your-safety-net)",
      },
    },
    week: 3,
  },
  {
    rows: {},
    week: 4,
  },
  {
    rows: {
      "In class": {
        text: "[Demo day](/assignments/demo-day/) 1 if a team registered for it; otherwise no class session",
      },
    },
    week: 5,
  },
  {
    rows: {},
    week: 6,
  },
  {
    rows: {
      "In class": {
        text: "workshop, [Peer Technical Design Review](/activities/technical-design/#peer-technical-design-review), with the team at the next table, all within the session",
      },
    },
    week: 7,
  },
  {
    rows: {
      "In class": {
        text: "workshop, [Identify Success Metrics](/activities/requirements/#identify-success-metrics), what number will prove the project worked",
      },
    },
    week: 8,
  },
  {
    rows: {},
    week: 9,
  },
  {
    rows: {
      "In class": {
        text: "[Demo day](/assignments/demo-day/) 2 if a team registered for it; otherwise no class session",
      },
    },
    week: 10,
  },
];
