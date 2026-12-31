import path from "path"
import { Effect } from "effect"
import type { Agent } from "@opencode-ai/agent/agent"
import type { InstanceContext } from "@opencode-ai/project/instance"
import type { Config } from "../config/index"
import { harnessPaths, resolveDocsDir } from "../config/harness"
import { HarnessEnv } from "./harness-env"
import type { MessageV2 } from "./message-v2"
import { PartID } from "./schema"
import { classifyRequest, requestText, triageSection, withTriageSection } from "./harness-triage"
import PROMPT_HARNESS from "./prompt/harness.txt"
import PROMPT_RESEARCH from "./prompt/research.txt"

/**
 * Mode-driven skill pipeline injection: when the session agent has a
 * `skillPipeline` field (e.g. "harness", "research"), persist the
 * corresponding mode prompt once as a synthetic part on the latest user
 * message. Lives in its own module so the opencode session loop
 * can import it without loading the whole core session prompt graph.
 */
const MODE_PROMPTS: Record<string, string> = {
  harness: PROMPT_HARNESS,
  research: PROMPT_RESEARCH,
}

const FULL_MEMORY_SENTENCE =
  "Memory: before resuming prior work, search `memory`; after a durable fix or decision, record it with `memory_add`."
const READ_ONLY_MEMORY_SENTENCE = "Memory: before resuming prior work, search `memory`."

// MiMo v0.1.11 session/prompt.ts:882-918 (persist the mode block once, retain it while unchanged, ignore older copies when it changes). Copies are found by their stable contract prefix so the model-visible text stays unchanged.
const MODE_BLOCK_PREFIXES = [
  "<system-reminder>\nYou are the Hordecode Harness Agent",
  "<system-reminder>\nYou are the Hordecode Research Agent",
  "<system-reminder>\nHarness output directories (absolute):",
]

const PLUGIN_TAG_PATTERNS = [
  /<dcp-message-id(?:\s[^>]*)?>[\s\S]*?<\/dcp-message-id>/g,
  /<dcp-system-reminder(?:\s[^>]*)?>[\s\S]*?<\/dcp-system-reminder>/g,
]

function canonicalBlockText(text: string) {
  return PLUGIN_TAG_PATTERNS.reduce((body, pattern) => body.replace(pattern, ""), text).trim()
}

function pathsBlock(paths: ReturnType<typeof harnessPaths>) {
  return [
    `Harness output directories (absolute): specs in \`${path.join(paths.docs, "specs")}\`, plans in \`${path.join(paths.docs, "plans")}\`, reports in \`${path.join(paths.docs, "reports")}\`.`,
    `Stage summaries go in \`${paths.stages}/<pipeline-id>/\`, eval JSON in \`${paths.eval}/\`, the eval summary in \`${paths.evalSummary}\`, and run evidence in \`${paths.evidence}/<run-id>/\`.`,
    `In harness skills, \`<harness-docs>\` is \`${paths.docs}\` and \`<harness-evidence>\` is \`${paths.evidence}\`. Both are also exported as HORDECODE_HARNESS_DOCS and HORDECODE_HARNESS_EVIDENCE to every shell command of this session and its subagents, so the gate scripts need no env prefix. \`<harness:eval>\` and the like mean the base directory shown when that skill loads.`,
  ].join("\n")
}

export const applyHarnessInjection = Effect.fn("SessionPrompt.applyHarnessInjection")(function* (
  msgs: MessageV2.WithParts[],
  agent: Agent.Info,
  cfg: Config.Info,
  ctx: InstanceContext,
  sessions: { updatePart: <T extends MessageV2.Part>(part: T) => Effect.Effect<T> },
) {
  const userMsg = msgs.findLast((msg) => msg.info.role === "user")
  if (!userMsg) return
  const pipeline = agent.skillPipeline
  const persist = Effect.fn("SessionPrompt.persistModeBlock")(function* (text: string) {
    const canonical = canonicalBlockText(text)
    const existing = msgs.flatMap((message) =>
      message.parts.flatMap((part) => {
        if (part.type !== "text" || !part.synthetic || part.ignored) return []
        const body = canonicalBlockText(part.text)
        return MODE_BLOCK_PREFIXES.some((prefix) => body.startsWith(prefix))
          ? [{ message, part, body }]
          : []
      }),
    )
    const retained = existing.findLast((entry) => entry.body === canonical)
    for (const entry of existing) {
      if (entry === retained) continue
      const updated = yield* sessions.updatePart({ ...entry.part, ignored: true })
      const index = entry.message.parts.findIndex((part) => part.id === entry.part.id)
      if (index >= 0) entry.message.parts[index] = updated
    }
    if (retained) return
    const part = yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: userMsg.info.id,
      sessionID: userMsg.info.sessionID,
      type: "text",
      text,
      synthetic: true,
    })
    userMsg.parts.push(part)
  })

  // Non-git projects carry worktree "/"; anchor to the instance directory (tool/shell.ts:772).
  const root = ctx.worktree === "/" ? ctx.directory : ctx.worktree

  // Subagents and peers of a harness session (agent without a pipeline): the same mapping, paths only.
  if (!pipeline) {
    const inherited = HarnessEnv.get(userMsg.info.sessionID as never)
    if (!inherited) return
    yield* persist(`<system-reminder>\n${pathsBlock(harnessPaths(root, cfg.harness))}\n</system-reminder>`)
    return
  }

  const promptText = MODE_PROMPTS[pipeline]
  if (!promptText) return

  const harnessCfg = cfg.harness
  let docsText: string
  if (pipeline === "harness") {
    // Only the harness agent gets the stage, eval and evidence paths and the session mapping.
    const paths = harnessPaths(root, harnessCfg)
    HarnessEnv.set(userMsg.info.sessionID as never, {
      HORDECODE_HARNESS_DOCS: paths.docs,
      HORDECODE_HARNESS_EVIDENCE: paths.evidence,
    })
    docsText = pathsBlock(paths)
  } else if (pipeline === "research") {
    const docsDir = resolveDocsDir(root, harnessCfg)
    docsText = `Save research skill outputs under \`findings/<run-id>/\` in the project root (\`${root}\`): brief, evidence, report, decision and per-phase evidence. Legacy research outputs under \`${docsDir}\` (specs, plans, reports) remain readable; they are not written by new runs.`
  } else {
    const docsDir = resolveDocsDir(root, harnessCfg)
    docsText = `Save ${pipeline} skill outputs: specs in \`${path.join(docsDir, "specs")}\`, plans in \`${path.join(docsDir, "plans")}\`, reports in \`${path.join(docsDir, "reports")}\`.`
  }
  const full = promptText.replace("{{harness_docs_dir}}", docsText)
  // Write half omitted when memory.disable_write is true.
  const text =
    cfg.memory?.disable_write === true ? full.replace(FULL_MEMORY_SENTENCE, READ_ONLY_MEMORY_SENTENCE) : full
  // Fork: harness.triage (default off) appends the routine-request section; off or complex leaves `text` untouched.
  yield* persist(pipeline === "harness" && harnessCfg?.triage === true ? withTriageSection(text, triageSection(classifyRequest(requestText(msgs)))) : text)
})
