export const meta = {
  name: "deep-research",
  description:
    "Deep research report generator — brief → plan angles → parallel sub-agents → reflect → single-writer cited report → cold review. Writes every artifact under findings/<runId>/ (resumable by passing the same runId).",
  whenToUse:
    'Use when the user wants a comprehensive, multi-source investigation written as a cited Markdown report. Best for broad research questions ("survey X", "what are the recent advances in Y", "compare the options for Z"). NOT for simple lookups (single WebSearch suffices) and NOT for precise fact-checking (use fact-check workflow instead). If the request is broad, ask one narrowing question first, then pass the refined question as args.',
  phases: [
    { title: "Brief", detail: "Refine the question into an unambiguous research brief" },
    { title: "Plan", detail: "Decompose brief into independent research angles" },
    { title: "Research", detail: "One sub-agent per angle in parallel, writing structured findings to disk" },
    { title: "Reflect", detail: "Gap-check against brief; spawn delta sub-agents if budget allows" },
    { title: "Write", detail: "Single agent writes the full cited Markdown report" },
    { title: "Review", detail: "Independent reviewer spot-checks citations; fail closed on reviewer failure" },
  ],
};

// Sandbox exposes `args` as a JSON value -- normalize bare strings gracefully.
const _a = (() => {
  if (args == null || args === undefined) return {};
  if (typeof args === "string") {
    try { const p = JSON.parse(args); return (typeof p === "object" && p !== null) ? p : { question: args }; }
    catch { return { question: args }; }
  }
  return typeof args === "object" ? args : {};
})();
const question = _a.question;
if (!question) throw new Error("args.question is required — pass {question: \"...\"} or a bare question string as args");
const baseDir = _a.dir ?? ".";
const today = _a.today;
if (!today) throw new Error("args.today (YYYY-MM-DD) is required — the host auto-injects this for built-in runs; if calling from a user script, pass it manually");
const runId = String(_a.runId ?? ("run-" + today + "-" + Math.floor(Math.random() * 0xffffffff).toString(36))).replace(/[^A-Za-z0-9._-]/g, "-");
const trimBase = String(baseDir).replace(/\/+$/, "");
const root = (trimBase === "" || trimBase === ".") ? `findings/${runId}` : `${trimBase}/findings/${runId}`;
const p = (rel) => `${root}/${rel}`;

// Budgets per depth. The script caps angles and deltaAngles; queryBudget and sources are limits stated in the prompts.
const DEPTH = {
  quick: { angles: 3, queryBudget: 4, deltaAngles: 0, sources: 8 },
  standard: { angles: 5, queryBudget: 6, deltaAngles: 3, sources: 15 },
  deep: { angles: 8, queryBudget: 8, deltaAngles: 4, sources: 25 },
}[_a.depth ?? "standard"];
if (!DEPTH) throw new Error(`invalid depth: ${_a.depth}`);
const AGENT_TIMEOUT_MS = 30 * 60 * 1000;
// The last allowed step has no tools, so a tight number loses the whole run: with 4 the brief was not written in 3 of 4
// real runs, with room 4 of 4 at the same cost (4 to 5 steps). MiMo 0.1.12 sets no number; this one only ends a loop.
const STEP_CAP = 40;

// Locked sub-agent prompt template.
const subagentPrompt = (n, angle, briefContext) => `You are a research sub-agent. Today is ${today}.

Research context: ${briefContext}

Your ONLY task — research this single angle, nothing else:
${angle}

Rules:
1. Run up to ${DEPTH.queryBudget} web searches. Start with 2-3 differently-phrased queries in parallel; refine based on what comes back. Prefer primary sources (official docs, papers, original announcements) over aggregators and SEO farms. If the WebSearch tool is unavailable, use DuckDuckGo HTML as fallback: WebFetch https://html.duckduckgo.com/html/?q=<query> (decode uddg param for real URLs). Also try free APIs: arXiv, Semantic Scholar, GitHub search, HN Algolia. If every search path fails, write "SEARCH UNAVAILABLE" under Dead ends and do not invent findings.
2. WebFetch the 3-6 most promising results to read actual content. Do not cite a page you did not fetch.
3. Judge each source: official/primary > reputable media/peer-reviewed > forums/blogs > content farms. Discard low-quality sources rather than citing them.
4. Extract findings as information-dense claims: include exact entities, numbers, dates, versions. One claim per finding.
5. Write your findings to ${p(`findings/F${n}.md`)} in EXACTLY this format:

# F${n}: ${angle}

## Findings

### [1] <one-sentence claim>
- quote: "<short verbatim supporting quote>"
- url: <source URL>
- source_type: primary | secondary | community
- published: <date if known, else unknown>
- confidence: high | medium | low

### [2] ...

## Dead ends
- <queries or sources that yielded nothing useful, one line each>

## Suggested follow-ups
- <at most 3 narrower questions worth a deeper look, or "none">

6. Aim for 5-12 findings. Depth beats breadth: 6 solid sourced claims beat 15 vague ones.
7. If the angle turns out unanswerable or results are thin, still write the file with whatever you found and say so under Dead ends.

Return ONLY: a 3-5 line summary, the file path written, finding count, overall confidence. Do NOT return raw page content.`;

// ---------- Brief  ----------
phase("Brief");
if (!(await exists(p("brief.md")))) {
  await agent(
    `You are the scoping step of a deep research run. Today is ${today}. No user is available — do NOT ask questions; write assumptions instead.
Research question (verbatim from user): "${question}"
${_a.context ? `Additional context from the requester: ${_a.context}` : ""}
Write ${p("brief.md")} with sections:
# Research Brief
**Date**: ${today} - **Depth**: ${_a.depth ?? "standard"}
## Question — the refined, unambiguous research question
## Scope — In: ... / Out: ... (explicit boundaries)
## Assumptions — audience, time frame, region, language; every guess you made goes here
Do nothing else. Do not plan angles yet.`,
    { label: "brief", steps: STEP_CAP, timeoutMs: AGENT_TIMEOUT_MS }
  );
  // The file is the result: an agent that wrote it and ended without a closing text (agent() gives null then) did its work.
  if (!(await exists(p("brief.md")))) throw new Error(`research run failed at Brief: brief.md not created. Partial outputs: ${root}.`);
}
log(`${p("brief.md")} ready`);

// ---------- Plan angles  ----------
phase("Plan");
const anglesSchema = {
  type: "object",
  properties: {
    briefContext: { type: "string", description: "2-3 line compression of the brief (topic, time frame, audience) to hand to sub-agents" },
    angles: { type: "array", items: { type: "string" }, description: "independent research angles, one sentence each" },
  },
  required: ["briefContext", "angles"],
};
let plan;
if (await exists(p("plan.json"))) {
  plan = JSON.parse(await readFile(p("plan.json")));
} else {
  plan = await agent(
    `You are the planning step of a deep research run. Read ${p("brief.md")}.
Decompose it into 3-${DEPTH.angles} INDEPENDENT research angles (no overlap; each answerable alone). Draw from these lenses as applicable: core facts/definitions · recent developments · quantitative data/benchmarks · counter-arguments & failure cases · practitioner experience · academic work · key players/alternatives.
Also compress the brief into a 2-3 line briefContext for sub-agents.`,
    { schema: anglesSchema, steps: STEP_CAP, timeoutMs: AGENT_TIMEOUT_MS }
  );
  if (!plan || !plan.angles || plan.angles.length === 0) throw new Error(`research run failed at Plan: no angles. Partial outputs: ${root}.`);
  plan.angles = plan.angles.slice(0, DEPTH.angles); // hard cap
  await writeFile(p("plan.json"), JSON.stringify(plan, null, 2));
}
log(`${plan.angles.length} angles planned`);

// ---------- Parallel research (round 1)  ----------
phase("Research");
const round1 = [];
for (let i = 0; i < plan.angles.length; i++) {
  const n = i + 1;
  if (!(await exists(p(`findings/F${n}.md`)))) round1.push({ n, angle: plan.angles[i] });
}
log(`${plan.angles.length - round1.length} findings exist, ${round1.length} to research`);
if (round1.length > 0) {
  const results = await parallel(
    round1.map(({ n, angle }) => () => agent(subagentPrompt(n, angle, plan.briefContext), { steps: STEP_CAP, timeoutMs: AGENT_TIMEOUT_MS }))
  );
  const missing = [];
  for (let i = 0; i < round1.length; i++) {
    const n = round1[i].n;
    if (!(await exists(p(`findings/F${n}.md`)))) missing.push(`F${n}: ${results[i] === null ? "no result" : `F${n}.md missing`}`);
  }
  if (missing.length)
    throw new Error(`research run failed at Research: ${missing.length} of ${round1.length} research sub-agents failed (${missing.join(", ")}). Partial outputs: ${root}.`);
}
let findingFiles = await glob(`${root}/findings/F*.md`);
if (findingFiles.length === 0) throw new Error(`research run failed at Research: round 1 produced no findings files. Partial outputs: ${root}.`);
const findingBodies = await Promise.all(findingFiles.map((file) => readFile(file)));
if (!findingBodies.some((body) => typeof body === "string" && /https?:\/\//i.test(body))) {
  throw new Error(`research unavailable: web search produced no sourced findings (no source URLs in ${root}/findings). Refusing to write an unsourced report. Partial outputs: ${root}.`);
}
log(`round 1 done: ${findingFiles.length} findings files`);

// ---------- Reflect (one round, hard ----------capped) ----------
phase("Reflect");
if (DEPTH.deltaAngles > 0 && !(await exists(p("reflect.json")))) {
  const reflect = await agent(
    `You are the reflection step of a deep research run. Read ${p("brief.md")} and EVERY file in ${p("findings")}/.
Against the brief, identify: (a) parts of the brief with no evidence; (b) major claims resting on a single source; (c) conflicts between sources worth resolving. Also consider the "Suggested follow-ups" sections in the findings.
Output at most ${DEPTH.deltaAngles} delta-angles — narrow, targeted research questions that would close the most important gaps. If coverage is already sufficient, output an empty array. Also list unresolved gaps that should surface in the report's "Open questions" section.`,
    {
      steps: STEP_CAP,
      timeoutMs: AGENT_TIMEOUT_MS,
      schema: {
        type: "object",
        properties: {
          deltaAngles: { type: "array", items: { type: "string" } },
          openQuestions: { type: "array", items: { type: "string" } },
        },
        required: ["deltaAngles", "openQuestions"],
      },
    }
  );
  // Fails like the other steps: an empty reflect.json would read as "no gaps" and a resumed run would skip the step.
  if (!reflect) throw new Error(`research run failed at Reflect: no result. Partial outputs: ${root}.`);
  const safe = reflect;
  safe.deltaAngles = (safe.deltaAngles || []).slice(0, DEPTH.deltaAngles); // hard cap
  await writeFile(p("reflect.json"), JSON.stringify(safe, null, 2));
}
const reflect = (await exists(p("reflect.json")))
  ? JSON.parse(await readFile(p("reflect.json")))
  : { deltaAngles: [], openQuestions: [] };

if (reflect.deltaAngles.length > 0) {
  phase("Research (delta)");
  const base = plan.angles.length;
  const round2 = [];
  for (let i = 0; i < reflect.deltaAngles.length; i++) {
    const n = base + i + 1;
    if (!(await exists(p(`findings/F${n}.md`)))) round2.push({ n, angle: reflect.deltaAngles[i] });
  }
  if (round2.length > 0) {
    const results = await parallel(
      round2.map(({ n, angle }) => () => agent(subagentPrompt(n, angle, plan.briefContext), { steps: STEP_CAP, timeoutMs: AGENT_TIMEOUT_MS }))
    );
    const missing = [];
    for (let i = 0; i < round2.length; i++) {
      const n = round2[i].n;
      if (!(await exists(p(`findings/F${n}.md`)))) missing.push(`F${n}: ${results[i] === null ? "no result" : `F${n}.md missing`}`);
    }
    if (missing.length)
      throw new Error(`research run failed at Research (delta): ${missing.length} of ${round2.length} research sub-agents failed (${missing.join(", ")}). Partial outputs: ${root}.`);
  }
  log("delta round done");
}
findingFiles = await glob(`${root}/findings/F*.md`);

// ---------- Write (single ----------point) ----------
phase("Write");
if (!(await exists(p("REPORT.md")))) {
  await agent(
    `You are the SOLE writer of a deep research report. Read ${p("brief.md")}, ${p("reflect.json")} (openQuestions), and EVERY file in ${p("findings")}/.
Write ${p("REPORT.md")} in one pass. Header: "> Generated ${today} · depth: ${_a.depth ?? "standard"} · workspace: ${root}".
Report structure: Executive summary (5-10 bullet conclusions with [n] citations) → Background & scope → Body sections organized by THEME (not by findings file) → Open questions (seeded from reflect.json) → Sources (numbered, dedup URLs, access date ${today}).
Hard rules: every non-obvious claim carries [n] resolving to a Sources entry whose URL appears in some findings file — never cite from memory; conflicts presented with both sides and dates; [single source] and [speculative] flags where applicable.
Do NOT re-search. If a gap blocks a section, state the gap.`,
    { label: "write", steps: STEP_CAP, timeoutMs: AGENT_TIMEOUT_MS }
  );
  if (!(await exists(p("REPORT.md")))) throw new Error(`research run failed at Write: REPORT.md not created. Partial outputs: ${root}.`);
}
log(`${p("REPORT.md")} ready`);

// ---------- Cold review  ----------
phase("Review");
const review = await agent(
  `You are an independent reviewer with NO prior context — judge only from files.
Read ${p("REPORT.md")} and every file in ${p("findings")}/.
Check: (a) claims lacking citations that need one; (b) check EVERY [n] citation — does the URL exist in some findings file and does the quoted source support the sentence (numbers in the sentence must appear in the source quote)?; (c) conclusions stronger than the evidence; (d) executive summary consistent with body.
Write findings to ${p("REVIEW.md")}.`,
  {
    steps: STEP_CAP,
    timeoutMs: AGENT_TIMEOUT_MS,
    schema: {
      type: "object",
      properties: {
        critical: { type: "number", description: "count of fabricated-citation or unsupported-claim findings" },
        summary: { type: "string" },
      },
      required: ["critical", "summary"],
    },
  }
);
if (!review || typeof review.critical !== "number") {
  throw new Error(`research run failed at Review: reviewer returned no result. Partial outputs: ${root}.`);
}
log(`review: ${review.summary}`);

let remaining = 0;
if (review.critical > 0) {
  phase("Fix");
  const fix = await agent(
    `Read ${p("REVIEW.md")} and fix ${p("REPORT.md")} accordingly: re-anchor citations to URLs actually present in ${p("findings")}/, otherwise weaken or remove unsupported claims. Never invent new sources.
Work through every finding, in the body as well as in the summary; make several edits per step. Then report how many critical findings are still unfixed.`,
    {
      label: "fix",
      steps: STEP_CAP,
      timeoutMs: AGENT_TIMEOUT_MS,
      schema: {
        type: "object",
        properties: { remaining: { type: "number", description: "critical findings of REVIEW.md that are still unfixed in REPORT.md" } },
        required: ["remaining"],
      },
    }
  );
  if (!fix || typeof fix.remaining !== "number") {
    throw new Error(`research run failed at Fix: fix agent returned no result. Partial outputs: ${root}.`);
  }
  remaining = fix.remaining;
}

return {
  runId,
  outputDir: root,
  angles: plan.angles.length,
  deltaAngles: reflect.deltaAngles.length,
  findingsFiles: findingFiles.length,
  reviewCritical: review.critical,
  // The fix step is not reviewed again; the caller must be able to say so.
  reviewStatus: remaining > 0 ? `${remaining} of ${review.critical} critical findings are still in the report, see REVIEW.md; the fixed report was not reviewed again` : review.critical > 0 ? "critical findings were fixed once; the fixed report was not reviewed again" : "no critical finding",
  report: p("REPORT.md"),
};
