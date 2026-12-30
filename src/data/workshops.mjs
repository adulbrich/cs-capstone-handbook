// The year's workshops, numbered within each term: the one list behind the
// Workshop badge under an activity's heading and the list on the Workshop
// Activities page. An activity's `key` is its page and its heading's anchor,
// and its `name` the heading; scripts/validate-activities.mjs checks both.

/** The workshops, in the order they run. */
export const WORKSHOPS = [
  {
    activities: [
      { key: "requirements#user-story-mapping", name: "User Story Mapping" },
    ],
    n: 1,
    term: "fall",
  },
  {
    activities: [
      {
        key: "technical-design#map-your-hard-to-reverse-decisions",
        name: "Map Your Hard-to-Reverse Decisions",
      },
    ],
    n: 2,
    term: "fall",
  },
  {
    activities: [
      {
        key: "testing-release-and-handoff#audit-your-safety-net",
        name: "Audit Your Safety Net",
      },
    ],
    n: 3,
    term: "fall",
  },
  {
    activities: [
      {
        key: "technical-design#peer-technical-design-review",
        name: "Peer Technical Design Review",
      },
    ],
    n: 4,
    term: "fall",
  },
  {
    activities: [
      {
        key: "requirements#identify-success-metrics",
        name: "Identify Success Metrics",
      },
    ],
    n: 5,
    term: "fall",
  },
  {
    activities: [
      {
        key: "planning-and-risk#dependency-mapping-or-critical-path-analysis",
        name: "Dependency Mapping or Critical Path Analysis",
      },
    ],
    n: 1,
    term: "winter",
  },
  {
    activities: [
      {
        key: "team-and-workflow#team-dysfunctions-assessment",
        name: "Team Dysfunctions Assessment",
      },
    ],
    n: 2,
    term: "winter",
  },
  {
    activities: [
      { key: "testing-release-and-handoff#test-plan", name: "Test Plan" },
    ],
    n: 3,
    term: "winter",
  },
  {
    activities: [
      { key: "working-with-users#find-users", name: "Find Users" },
      { key: "working-with-users#engage-users", name: "Engage Users" },
    ],
    n: 4,
    term: "winter",
  },
  {
    activities: [
      {
        key: "team-and-workflow#team-health-assessment",
        name: "Team Health Assessment",
      },
    ],
    n: 1,
    term: "spring",
  },
];
