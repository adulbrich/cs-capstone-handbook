// The year's workshops: the one list behind the Workshop badge under an
// activity's heading and the list under Workshop Activities on Working as a Team. An
// activity's `key` is its page and its heading's anchor, and its `name` the
// heading; scripts/validate-activities.mjs checks both.

/**
 * Each term's workshops in the order they run, each the activities it runs.
 * A workshop's number is its place in its term's list.
 */
const BY_TERM = {
  fall: [
    [{ key: "requirements#user-story-mapping", name: "User Story Mapping" }],
    [
      {
        key: "technical-design#map-your-hard-to-reverse-decisions",
        name: "Map Your Hard-to-Reverse Decisions",
      },
    ],
    [
      {
        key: "testing-release-and-handoff#audit-your-safety-net",
        name: "Audit Your Safety Net",
      },
    ],
    [
      {
        key: "technical-design#peer-technical-design-review",
        name: "Peer Technical Design Review",
      },
    ],
    [
      {
        key: "requirements#identify-success-metrics",
        name: "Identify Success Metrics",
      },
    ],
  ],
  spring: [
    [
      {
        key: "team-and-workflow#team-health-assessment",
        name: "Team Health Assessment",
      },
    ],
  ],
  winter: [
    [
      {
        key: "planning-and-risk#dependency-mapping-or-critical-path-analysis",
        name: "Dependency Mapping or Critical Path Analysis",
      },
    ],
    [
      {
        key: "team-and-workflow#team-dysfunctions-assessment",
        name: "Team Dysfunctions Assessment",
      },
    ],
    [{ key: "testing-release-and-handoff#test-plan", name: "Test Plan" }],
    [
      { key: "working-with-users#find-users", name: "Find Users" },
      { key: "working-with-users#engage-users", name: "Engage Users" },
    ],
  ],
};

/** Every workshop: its term, its number within the term, its activities. */
export const WORKSHOPS = Object.entries(BY_TERM).flatMap(([term, workshops]) =>
  workshops.map((activities, i) => ({ activities, n: i + 1, term }))
);
