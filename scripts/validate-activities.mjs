#!/usr/bin/env node
// Validates the activity pages against .claude/skills/cs46x-activities.
//
// An ACTIVITY is a `##` section carrying an `<ActivityMeta>` badge line. That
// is the whole definition, and it is mechanical on purpose: page framing and
// closing prose also use `##`, so counting headings alone silently counts
// non-activities.
//
// Which activities run as workshops is src/data/workshops.mjs, and the badge
// line reads it from there.
//
//   1. The badge line sits two lines below its heading (blank line between),
//      once per section, and its `anchor` is the heading's slug, so the
//      component looks up the activity the heading names. `effort`, when
//      present, is on the fixed scale. A hand-written audience or tier badge
//      is reported: those are retired.
//   2. Every workshop is in a real term and names a real activity, by its key
//      and its heading, and no activity is in two workshops. The
//      Workshop badge and the workshop page's list are rendered by
//      components, so the build's link validator never sees them.
//   3. An activity or guide page is standalone. It never links an assignment
//      page, never says "workshop", and never places itself in a term, a
//      numbered week, or a "first half" or "second half" (of a class session
//      on an activity page, of the project on a guide). Nor does it measure
//      itself by the course calendar ("three terms", "ten weeks", "this
//      year", "a year left") or name the course staff ("TA"). The patterns are a
//      floor: a spelled-out week or a bare "term" passes them and is still a
//      violation the page's skill asks a human to read for. Activities had
//      drifted to sixty-one backlinks and ten sessions described by the
//      clock. Guides held the assignment-link half by convention (zero
//      backlinks across nineteen files) and still carried about sixty term
//      and week references, the shipping guide built on the course calendar,
//      because nothing checked them. A reader who is not enrolled should be
//      able to use any page in either directory. Guide links and external
//      sources stay, and the direction of travel is one way: assignments link
//      to both. The generated badge line is the one exception: it names the
//      workshop an activity runs in, and it is computed, not prose.
//      An activity page also never names an assignment in prose ("an RFC",
//      "your sprint notes"), and every assignment title must be classified
//      in ASSIGNMENT_NAMES, so a new assignment cannot slip past the list.
//
//   4. Every activity carries a closing "A good output is..." line. The
//      deliverable line is the only quality signal an activity has, and it is
//      what lets a student self-check.
//
// Run: node scripts/validate-activities.mjs

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSHOPS } from "../src/data/workshops.mjs";
import {
  activityKey,
  EFFORT_SCALE,
  LEGEND_PAGE_ID,
  slugify,
  workshopOf,
} from "../src/lib/activity-links.mjs";
import { OUTCOME_TAG } from "../src/lib/rubric-csv.mjs";
import { TERMS } from "../src/lib/tools/term-label.mjs";

const ASSIGNMENTS_DIR = "src/content/docs/assignments";
const ACTIVITIES_DIR = "src/content/docs/activities";
const GUIDES_DIR = "src/content/docs/guides";

// The badge line belongs on the line after the blank line under the heading.
// The scan window is wider than that only so a badge line pushed down by a
// second blank line or an MDX comment is still found and reported.
const BADGE_WINDOW_LINES = 4;
const META_TAG_RE = /<ActivityMeta\b[^>]*>/u;
// One attribute of a badge-line tag, or null when it is absent.
const metaAttr = (tag, name) =>
  tag?.match(new RegExp(`\\b${name}="([^"]*)"`, "u"))?.[1] ?? null;
// The badges the badge line replaced. One left on an activity page is a
// hand-written second copy of what the component computes.
const RETIRED_BADGE_RE =
  /<Badge[^>]*text="(?:Individual Activity|Team Activity|Workshop|Recommended)"/u;

// The section body runs to the next h2 or end of file.
function sectionEnd(lines, start) {
  for (let j = start + 1; j < lines.length; j += 1) {
    if (lines[j].startsWith("## ")) {
      return j;
    }
  }
  return lines.length;
}

// True when the last "A good output" line is the final non-blank line of the
// section. Nothing may follow it: the Feeds line used to be the one exception
// and no longer exists.
function outputIsClosing(bodyLines) {
  const at = bodyLines.findLastIndex((l) => l.startsWith("A good output"));
  if (at === -1) {
    return true; // reported separately as a missing deliverable
  }
  return bodyLines.slice(at + 1).every((l) => l.trim() === "");
}

function readSection(page, lines, i) {
  const heading = lines[i].slice(3).trim();
  const badgeWindow = lines.slice(i + 1, i + 1 + BADGE_WINDOW_LINES).join("\n");
  const bodyLines = lines.slice(i + 1, sectionEnd(lines, i));
  const body = bodyLines.join("\n");
  const tag = badgeWindow.match(META_TAG_RE)?.[0] ?? null;
  return {
    anchor: metaAttr(tag, "anchor"),
    effort: metaAttr(tag, "effort"),
    hasOutput: /^A good output/mu.test(body),
    heading,
    // One badge line, on the line after the blank line after the heading.
    metaPlaced:
      lines[i + 1] === "" &&
      (lines[i + 2] ?? "").startsWith("<ActivityMeta") &&
      bodyLines.filter((l) => l.includes("<ActivityMeta")).length === 1,
    outputIsClosing: outputIsClosing(bodyLines),
    page,
    retiredBadges: bodyLines.filter((l) => RETIRED_BADGE_RE.test(l)).length,
    slug: slugify(heading),
    tag,
  };
}

// How a message names an activity, or a section that should have been one.
const activityLabel = (section) => `"${section.heading}" (${section.page})`;

// Collect every activity, keyed "page#slug". Also collect the near misses:
// sections still carrying a retired hand-written badge and no badge line,
// which are reported rather than skipped as prose.
function readActivities() {
  const activities = new Map();
  const unlabeled = [];
  for (const file of readdirSync(ACTIVITIES_DIR)) {
    if (!file.endsWith(".mdx") || file === "introduction.mdx") {
      continue;
    }
    const page = file.slice(0, -4);
    const lines = readFileSync(join(ACTIVITIES_DIR, file), "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].startsWith("## ")) {
        continue;
      }
      const section = readSection(page, lines, i);
      if (!section.tag) {
        if (section.retiredBadges > 0) {
          unlabeled.push(section);
        }
        continue;
      }
      activities.set(activityKey(page, section.slug), section);
    }
  }
  return { activities, unlabeled };
}

// Every assignment's title and file. Each page under assignments/ but the
// course policies holds one kind of work, one `##` section per assignment
// (#753).
function readAssignments() {
  const assignments = [];
  for (const file of readdirSync(ASSIGNMENTS_DIR)) {
    if (!file.endsWith(".mdx") || file === "introduction.mdx") {
      continue;
    }
    const lines = readFileSync(join(ASSIGNMENTS_DIR, file), "utf8").split("\n");
    for (const line of lines) {
      if (line.startsWith("## ")) {
        assignments.push({ file, title: line.slice(3).trim() });
      }
    }
  }
  return assignments;
}

const { activities, unlabeled } = readActivities();
const assignments = readAssignments();
const problems = [];

// Rule 1, the near miss: a section with a hand-written badge and no badge line.
for (const section of unlabeled) {
  problems.push(
    `no badge line: ${activityLabel(section)} carries a hand-written audience or tier badge and no <ActivityMeta>, so it is not counted as an activity`
  );
}

// Rule 2: every workshop is in a real term and names real activities, each in
// one workshop only, since an activity's badge line shows one.
const inWorkshops = new Set();
for (const { activities: named, n, term } of WORKSHOPS) {
  if (!TERMS.includes(term)) {
    problems.push(
      `workshop: "${term}" in src/data/workshops.mjs is no term; use ${TERMS.join(", ")}`
    );
  }
  for (const { key, name } of named) {
    if (inWorkshops.has(key)) {
      problems.push(
        `workshop: ${key} is in two workshops in src/data/workshops.mjs`
      );
    }
    inWorkshops.add(key);
    if (activities.get(key)?.heading !== name) {
      problems.push(
        `workshop: ${term} workshop ${n} in src/data/workshops.mjs names "${name}" at ${key}, which is no activity heading`
      );
    }
  }
}

// Rules 1 and 4.
for (const activity of activities.values()) {
  if (!activity.metaPlaced) {
    problems.push(
      `badge placement: ${activityLabel(activity)} must carry one <ActivityMeta> line, two lines below the heading (blank line between)`
    );
  }
  if (activity.anchor !== activity.slug) {
    problems.push(
      `badge anchor: ${activityLabel(activity)} has anchor="${activity.anchor ?? ""}", but its heading's anchor is "${activity.slug}"`
    );
  }
  if (activity.effort !== null && !EFFORT_SCALE.includes(activity.effort)) {
    problems.push(
      `effort off the scale: ${activityLabel(activity)} has effort="${activity.effort}"; use one of ${EFFORT_SCALE.join(", ")}`
    );
  }
  if (activity.retiredBadges > 0) {
    problems.push(
      `hand-written badge: ${activityLabel(activity)} still carries an Individual, Team, Workshop, or Recommended badge; <ActivityMeta> computes the badge line`
    );
  }
  if (!activity.hasOutput) {
    problems.push(
      `missing deliverable: ${activityLabel(activity)} has no closing "A good output is..." line`
    );
  }
  if (!activity.outputIsClosing) {
    problems.push(
      `deliverable not last: ${activityLabel(activity)} has prose after its "A good output" line, which has to close the section`
    );
  }
}

// --- Rule 3: activity and guide pages are standalone -------------------------
// Each pattern is something a reader outside this course cannot resolve. The
// two exemptions are real external events, not sessions of this course, and
// they are listed rather than pattern-matched so that adding a third is a
// deliberate act. A week number is banned outright, not only a course week:
// the pattern cannot tell "fall week 3" from "a plan made in week 2", and an
// illustration reads as well in durations ("a month later") as in numbers.
const STANDALONE_RULES = [
  [/\]\(\/assignments\//u, "links an assignment page"],
  [/\b(?:first|second) half\b/iu, 'says "first half" or "second half"'],
  [/\bworkshops?\b/iu, 'says "workshop"'],
  [/\bweeks? \d/iu, "names a week number"],
  [/\bin (?:the )?(?:fall|winter|spring)\b/iu, "places itself in a term"],
  [
    /\b(?:fall|winter|spring) (?:week|term|session|workshop)/iu,
    "places itself in a term",
  ],
  [/\bthree terms\b/iu, 'says "three terms", the course calendar'],
  [/\bten weeks\b/iu, 'says "ten weeks", the length of a term'],
  [
    /\b(?:this|next|last) (?:academic )?year\b/iu,
    "places itself in the school year",
  ],
  [/\ba year left\b/iu, "measures the project by the school year"],
  // Case-sensitive, so lowercase "ta" does not trip it; \b keeps it out of words.
  [/\bTAs?\b/u, "names the course staff (TA)"],
];
const STANDALONE_EXEMPT = new Set([
  // The OSU Advantage Accelerator's Iterate program is an external event the
  // team registers for, and calling it anything but a workshop would be wrong.
  "activities/requirements#osu-advantage-accelerators-iterate-program",
  // "Present at a conference or workshop" is an outreach channel.
  "activities/working-with-users#find-users",
]);
// An activity page also never names a course assignment, because a reader
// outside the course has no RFC or Expo to prepare. Every assignment title is
// a key here, so a new assignment fails the check until someone decides how
// prose may name it. A pattern is the course's name for the work; null means
// the title is the industry practice's own name ("team charter", "incident
// postmortem"), which any reader resolves, or is already covered above.
// Guides are not read: they cite the industry names, RFC among them, as
// industry practice.
const ASSIGNMENT_NAMES = new Map([
  ["Bidding Survey", /\bbidding[\s-]surveys?\b/iu],
  [
    "Career and Individual Retrospective",
    /\bindividual[\s-]retrospectives?\b/iu,
  ],
  // Bare "defense" is ordinary English and opens a quoted attribution.
  ["Defense", /\b(?:design|project|technical|final)[\s-]defen[cs]es?\b/iu],
  ["Definition of Shipped", /\bdefinitions?[\s-]of[\s-]shipped\b/iu],
  ["Demo Day", /\bdemo[\s-]days?\b/iu],
  // Bare "Expo" is also the React Native framework.
  ["Engineering Expo", /\bengineering[\s-]expos?\b|\bat the expo\b/iu],
  ["Incident Postmortem", null],
  ["Landing Page", null],
  ["Peer Evaluations", /\bpeer[\s-]evaluations?\b/iu],
  ["Project Handoff", null],
  ["Project Partner Evaluation", /\bpartner[\s-]evaluations?\b/iu],
  ["Project Retrospective", null],
  ["Release and Metrics", /\brelease[\s-]and[\s-]metrics\b/iu],
  ["Repo Checkpoints", /\brepo(?:sitory)?[\s-]checkpoints?\b/iu],
  ["Resume and Intent", /\bresume[\s-]and[\s-]intent\b/iu],
  ["RFC", /\bRFCs?\b|\brequests?[\s-]for[\s-]comments?\b/iu],
  ["Sprint Notes", /\bsprint[\s-]notes?\b/iu],
  ["Team Charter", null],
  ["Term Retrospective", /\bterm[\s-]retrospectives?\b/iu],
  ["Term Startup", /\bterm[\s-]startups?\b/iu],
  ["Workshop Activities", null], // the "workshop" rule above covers it
]);
const assignmentTitles = new Set(assignments.map((a) => a.title));
for (const { file, title } of assignments) {
  if (!ASSIGNMENT_NAMES.has(title)) {
    problems.push(
      `unclassified assignment title: assignments/${file} has the section ${JSON.stringify(title)}; add it to ASSIGNMENT_NAMES in scripts/validate-activities.mjs`
    );
  }
}
for (const title of ASSIGNMENT_NAMES.keys()) {
  if (!assignmentTitles.has(title)) {
    problems.push(
      `stale assignment title: ASSIGNMENT_NAMES lists ${JSON.stringify(title)}, which no section under ${ASSIGNMENTS_DIR} is titled`
    );
  }
}
const ASSIGNMENT_NAME_RULES = [...ASSIGNMENT_NAMES]
  .filter(([, pattern]) => pattern)
  .map(([title, pattern]) => [pattern, `names the ${title} assignment`]);
const ACTIVITY_RULES = [...STANDALONE_RULES, ...ASSIGNMENT_NAME_RULES];
// A third-party URL is someone else's slug, not this page's prose: a link
// whose slug ends in "-workshop" is not the page saying "workshop". Internal
// links are kept, because the assignment-link rule reads them.
const EXTERNAL_LINK_TARGET_RE = /\]\(https?:\/\/[^)]*\)/gu;

// Every MDX page under activities/ and guides/, with the directory's short
// name for messages and keys. Rule 3 and the outcome-tag and grading-language
// check below both read exactly these pages.
function* activityAndGuidePages() {
  for (const [dir, kind] of [
    [ACTIVITIES_DIR, "activities"],
    [GUIDES_DIR, "guides"],
  ]) {
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".mdx")) {
        yield { dir, file, kind };
      }
    }
  }
}

for (const { dir, kind, file } of activityAndGuidePages()) {
  // The activities index is the page that explains what the badge line
  // means, so it is the one page allowed to say "workshop". The guides index
  // gets no such pass.
  if (dir === ACTIVITIES_DIR && file === "introduction.mdx") {
    continue;
  }
  const page = `${kind}/${file.slice(0, -4)}`;
  const pageRules = kind === "activities" ? ACTIVITY_RULES : STANDALONE_RULES;
  let section = null;
  for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
    if (line.startsWith("## ")) {
      section = `${page}#${slugify(line.slice(3).trim())}`;
    }
    // The generated badge line names a workshop by design; it is markup,
    // not prose.
    if (line.startsWith("<ActivityMeta")) {
      continue;
    }
    // An exemption is for an external event's name, so it waives the
    // standalone patterns but never the assignment names.
    let rules = pageRules;
    if (STANDALONE_EXEMPT.has(section)) {
      rules = kind === "activities" ? ASSIGNMENT_NAME_RULES : [];
    }
    const prose = line.replace(EXTERNAL_LINK_TARGET_RE, "]()");
    for (const [pattern, what] of rules) {
      if (pattern.test(prose)) {
        problems.push(
          `not standalone: ${kind}/${file} ${what}: ${JSON.stringify(line.trim().slice(0, 110))}`
        );
      }
    }
  }
}

// --- Activities and guides: no outcome tags, no grading language -------------
// Outcome tags belong only in rubric CSVs; a tag anywhere else looks like
// coverage and counts as nothing. Point values and percentages next to "grade", "rubric" or
// "criterion" are assignment-page content. A bare "%" or "points" is not
// flagged, because the gen-AI and sprint guides use both legitimately.
const OUTCOME_TAG_IN_TEXT_RE = new RegExp(
  String.raw`\b(${OUTCOME_TAG})\b`,
  "gu"
);
const GRADE_NUMBER_RE = /\b\d+(?:\.\d+)?(?:%| points?\b)/gu;
const GRADE_WORD_RE =
  /\b(?:grad(?:e|ed|es|ing)|rubric|(?<!success )criteri(?:on|a))\b/iu;
const GRADE_CONTEXT_CHARS = 60;

for (const { dir, file, kind } of activityAndGuidePages()) {
  const source = readFileSync(join(dir, file), "utf8");
  const where = `${kind}/${file}`;
  for (const m of source.matchAll(OUTCOME_TAG_IN_TEXT_RE)) {
    problems.push(
      `outcome tag: ${where} mentions ${m[1]}; tags belong only in assignment rubric CSVs`
    );
  }
  for (const m of source.matchAll(GRADE_NUMBER_RE)) {
    const context = source.slice(
      Math.max(0, m.index - GRADE_CONTEXT_CHARS),
      m.index + m[0].length + GRADE_CONTEXT_CHARS
    );
    if (GRADE_WORD_RE.test(context)) {
      problems.push(
        `grading language: ${where} says "${m[0]}" next to a grading word: ${JSON.stringify(context.replace(/\s+/gu, " ").trim())}`
      );
    }
  }
}

// The library page counts the activities in prose. An exact number went stale
// within a month, so the prose says "more than a hundred" and this asserts
// both that the phrase is still there and that it is still true. If the count
// drops to a hundred, change the phrase and this in the same commit.
const LIBRARY_CLAIM = /more than a hundred/iu;
const LIBRARY_CLAIM_MIN = 101;
const LIBRARY_PAGE = join(ACTIVITIES_DIR, "introduction.mdx");
if (!LIBRARY_CLAIM.test(readFileSync(LIBRARY_PAGE, "utf8"))) {
  problems.push(
    `library count: ${LIBRARY_PAGE} no longer says "more than a hundred"; there are ${activities.size} activities`
  );
}
if (activities.size < LIBRARY_CLAIM_MIN) {
  problems.push(
    `library count: ${LIBRARY_PAGE} claims more than a hundred activities but there are ${activities.size}`
  );
}

// The badge legend's example is one <ActivityMeta> naming another page's
// activity; its effort and wholeTeam are a copy of that activity's own badge
// line, and the <BadgeLegend> caption names its heading, so both must still
// match it.
const legendSource = readFileSync(
  join("src/content/docs", `${LEGEND_PAGE_ID}.mdx`),
  "utf8"
);
const examples = [...legendSource.matchAll(new RegExp(META_TAG_RE, "gu"))];
const caption = legendSource.match(/<BadgeLegend\b[^>]*>/u)?.[0] ?? null;
const hasWholeTeam = (tag) => /\bwholeTeam\b/u.test(tag);
if (examples.length === 1) {
  const [tag] = examples[0];
  const key = activityKey(metaAttr(tag, "page"), metaAttr(tag, "anchor"));
  const own = activities.get(key);
  if (own) {
    if (
      metaAttr(tag, "effort") !== own.effort ||
      hasWholeTeam(tag) !== hasWholeTeam(own.tag)
    ) {
      problems.push(
        `badge legend: the example ${tag} no longer matches ${activityLabel(own)}'s own badge line, ${own.tag}`
      );
    }
    if (metaAttr(caption, "activity") !== own.heading) {
      problems.push(
        `badge legend: ${caption ?? "a missing <BadgeLegend> tag"} should name the example's activity, "${own.heading}"`
      );
    }
  } else {
    problems.push(
      `badge legend: the example ${tag} names ${key}, which is not an activity`
    );
  }
} else {
  problems.push(
    `badge legend: ${LEGEND_PAGE_ID}.mdx has ${examples.length} example <ActivityMeta> lines; the legend shows exactly one`
  );
}

const inClass = [...activities.keys()].filter(workshopOf).length;
console.log(
  `Activities: ${activities.size}, ${inClass} of them run in the ${WORKSHOPS.length} workshops`
);

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):`);
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  console.error(
    "\nSee .claude/skills/cs46x-activities/SKILL.md for the rules."
  );
  process.exit(1);
}
console.log(
  "Every badge line is placed and anchored, and every workshop names an activity."
);
