// The year's workshops: the one list behind the Workshop badge under an
// activity's heading and the list under Workshop Activities on Working as a Team. An
// activity's `key` is its page and its heading's anchor, and its `name` the
// heading; scripts/validate-activities.mjs checks both.

/**
 * Each term's workshops in the order they run: the activities each one runs,
 * and the later work it helps with.
 * A workshop's number is its place in its term's list.
 */
const BY_TERM = {
  fall: [
    {
      activities: [
        { key: "requirements#user-story-mapping", name: "User Story Mapping" },
      ],
      helps:
        "your requirements document, and the Definition of Shipped in winter",
    },
    {
      activities: [
        {
          key: "technical-design#map-your-hard-to-reverse-decisions",
          name: "Map Your Hard-to-Reverse Decisions",
        },
      ],
      helps: "choosing the decision your RFC is about",
    },
    {
      activities: [
        {
          key: "testing-release-and-handoff#audit-your-safety-net",
          name: "Audit Your Safety Net",
        },
      ],
      helps: "the build health every repo checkpoint looks at",
    },
    {
      activities: [
        {
          key: "technical-design#peer-technical-design-review",
          name: "Peer Technical Design Review",
        },
      ],
      helps: "revising your RFC, and the technical questions at the defense",
    },
    {
      activities: [
        {
          key: "requirements#identify-success-metrics",
          name: "Identify Success Metrics",
        },
      ],
      helps:
        "the first draft of your Definition of Shipped, and the numbers in your spring report",
    },
  ],
  spring: [
    {
      activities: [
        {
          key: "team-and-workflow#team-health-assessment",
          name: "Team Health Assessment",
        },
      ],
      helps:
        "the project retrospective, and updating your team charter for the last term",
    },
  ],
  winter: [
    {
      activities: [
        {
          key: "planning-and-risk#dependency-mapping-or-critical-path-analysis",
          name: "Dependency Mapping or Critical Path Analysis",
        },
      ],
      helps: "the Definition of Shipped: what you wait on, named and started",
    },
    {
      activities: [
        {
          key: "team-and-workflow#team-dysfunctions-assessment",
          name: "Team Dysfunctions Assessment",
        },
      ],
      helps: "the peer evaluation: you name a problem before the survey does",
    },
    {
      activities: [
        { key: "testing-release-and-handoff#test-plan", name: "Test Plan" },
      ],
      helps: "Repo Checkpoint 3: tests in CI before real users arrive",
    },
    {
      activities: [
        { key: "working-with-users#find-users", name: "Find Users" },
        { key: "working-with-users#engage-users", name: "Engage Users" },
      ],
      helps:
        "Repo Checkpoints 3 and 4: a session scheduled with a real user, then your notes from it",
    },
  ],
};

/** Every workshop: its term, its number within the term, its activities, and what it helps with. */
export const WORKSHOPS = Object.entries(BY_TERM).flatMap(([term, workshops]) =>
  workshops.map((workshop, i) => ({ ...workshop, n: i + 1, term }))
);
