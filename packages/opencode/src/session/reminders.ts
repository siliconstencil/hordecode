import path from "path"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import { Session } from "./session"
import { memoryPath, metaDir, projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import PROMPT_PLAN from "./prompt/plan.txt"
import BUILD_SWITCH from "./prompt/build-switch.txt"
// plan-mode.txt edit adds a read-only memory sentence; upstream opencode v1.19.6 packages/opencode/src/session/prompt/plan-mode.txt:70 ends after the Phase 5 note.
import PLAN_MODE from "./prompt/plan-mode.txt"
import { Flag } from "@opencode-ai/core/flag/flag"
import { builtinSkillRoot, matchDocumentSkills } from "@opencode-ai/skill/builtin/extract"
import { documentSkillReminder } from "@opencode-ai/core/session/prompt/reminder-texts"
import { multiSkillReminder, planStillActiveReminder, skillContentReminder } from "./reminder-texts"
import { Skill } from "@/skill"
import { isSkillSearchDisabled, type SkillSearchModel } from "@/skill/search"
import { SkillCatalog } from "./skill-catalog"
import { skillSearchGated } from "./skill-search-gate"
import { StatusReminder } from "./status-reminder"
import type { MCP } from "../mcp"
import { maxSubagentsLimit, subagentDepthLimit } from "@/tool/subagent-limits"
import { AdvisorRuntime } from "./advisor/runtime"
import { Config } from "@/config/config"
import { Question } from "@/question"
import { BackgroundJob } from "@/background/job"

// FORK_DELTA: MEMPORT port of MiMo v0.1.16 session/prompt.ts:212-253. The real project
// and session paths ride one user message per context window; the system-prompt block
// keeps the placeholders so it stays byte-stable across projects and sessions.
export const SESSION_MEMORY_DIR_MARKER = "Current session memory directory:"

// skill-search trigger ported from MiMo v0.1.12
// session/skill-search-reminder.ts:23-79, injected at prompt.ts:960-972.
export const SKILL_SEARCH_REMINDER_MARKER = "Skill search trigger:"
const SKILL_SEARCH_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000

const SKILL_QUERY_GUIDANCE = [
  "Describe the required capability and final deliverable; treat file types such as CSV as inputs, not automatically as the target skill.",
  "Office examples:",
  "- Excel/CSV: analyze or clean data, work with formulas and tables, or create charts and workbooks.",
  "- PowerPoint/PPT: create, revise, or review a presentation or executive deck.",
  "- Word/DOCX: draft, edit, review, or format a document or report.",
  "- PDF: extract or review content, generate a PDF, or preserve and inspect page layout.",
  'Code examples: code review, debugging, test generation, security or performance analysis, frontend design, and other specialized engineering workflows.',
  'For example, "analyze gender_submission.csv" should express data analysis as the capability, the CSV dataset as input, and findings as output.',
  "These are examples of likely specialized workflows, not requirements to call a tool.",
]

function skillSearchTriggerEnabled() {
  const value = process.env.HORDECODE_ENABLE_SKILL_SEARCH_REMINDER?.toLowerCase()
  return value !== "false" && value !== "0"
}

// Gated skill search, default on (session/skill-search-gate.ts):
// no unconditional "call skill_search" order; search only when no listed skill description covers the task or
// the user asks, one search per turn, no retry after an empty result (enforced in tool/skill-search.ts).
// Measured: the unconditional reminder produced 22/23 searches with 20/22 no-match.
export { skillSearchGated }

export const SKILL_SEARCH_GATED_TEXT = [
  "<system-reminder>",
  "Skill search trigger: call skill_search only when no skill description in the listed catalog covers this task, or the user asks for a skill.",
  "At most one skill_search per turn; after an empty result, do not search again.",
  "</system-reminder>",
].join("\n")

export function skillSearchReminder(input: { currentUserAt: number; previousUserAt?: number }) {
  if (skillSearchGated()) {
    if (input.previousUserAt !== undefined && input.currentUserAt - input.previousUserAt < SKILL_SEARCH_REFRESH_INTERVAL_MS)
      return
    return SKILL_SEARCH_GATED_TEXT
  }
  if (input.previousUserAt === undefined) {
    return [
      "<system-reminder>",
      "Skill search trigger: this is the first user query in the session.",
      "You should call skill_search before starting the task.",
      "First rewrite the request as a Skill Query containing action, input, output, and audience when available.",
      ...SKILL_QUERY_GUIDANCE,
      "</system-reminder>",
    ].join("\n")
  }
  if (input.currentUserAt - input.previousUserAt < SKILL_SEARCH_REFRESH_INTERVAL_MS) return
  return [
    "<system-reminder>",
    "Skill search trigger: at least 12 hours passed since the previous user query.",
    "By default: call skill_search before acting, unless the user explicitly references the current task or current artifact.",
    "When searching, rewrite the request as a Skill Query containing action, input, output, and audience when available.",
    ...SKILL_QUERY_GUIDANCE,
    "</system-reminder>",
  ].join("\n")
}

/** True when `parts` already carries a non-ignored synthetic text reminder containing `marker`. */
export function hasSyntheticReminder(parts: readonly SessionV1.Part[], marker: string): boolean {
  return parts.some((p) => p.type === "text" && p.synthetic === true && !p.ignored && p.text.includes(marker))
}

// A DCP/compaction notice is persisted as an ignored-only user message. It is
// not a turn, so it must not receive per-window reminders: doing so gives the
// notice non-ignored content and makes the next loop process it as a request.
function ignoredOnly(message: SessionV1.WithParts): boolean {
  return message.parts.length > 0 && message.parts.every((p) => p.type === "text" && p.ignored === true)
}

// Hordecode: the project MEMORY.md line reflects the file's real state (MiMo v0.1.12 llm.ts:150 always names it);
// agents otherwise read a path that never exists when memory writes are off.
export function buildMemoryPathsReminderText(input: {
  projectMemoryFile: string
  sessionDir: string
  projectMemoryExists?: boolean
  writable?: boolean
}): string {
  const exists = input.projectMemoryExists ?? true
  const project = exists
    ? `- Project memory: ${input.projectMemoryFile}`
    : input.writable === false
      ? "- Project memory: none exists for this project and memory writes are off; do not read for it."
      : `- Project memory: ${input.projectMemoryFile} (not created yet)`
  return [
    "<system-reminder>",
    "Memory paths for this conversation — the real values of `<project_id>` and `<session_id>` in the Memory system instructions:",
    project,
    `- ${SESSION_MEMORY_DIR_MARKER} ${input.sessionDir}/`,
    "</system-reminder>",
  ].join("\n")
}

// `messages` starts at the latest checkpoint/compaction boundary, so the first own
// user message is the session's first message or the boundary. A user message
// followed by any model reply (compaction summaries excluded) was already sent
// without the reminder; rewriting sent history would invalidate the cached prefix,
// so copied fork history and sessions predating the reminder get it on the newest
// own user message instead.
export function memoryPathsReminderTarget(input: {
  messages: readonly SessionV1.WithParts[]
  sessionID: string
  dir: string
}): SessionV1.WithParts | undefined {
  const users = input.messages.filter(
    (m) => m.info.role === "user" && m.info.sessionID === input.sessionID && !ignoredOnly(m),
  )
  if (users.some((m) => hasSyntheticReminder(m.parts, `${SESSION_MEMORY_DIR_MARKER} ${input.dir}/`))) return undefined
  const unsent = (target: SessionV1.WithParts | undefined) =>
    target &&
    !input.messages
      .slice(input.messages.indexOf(target) + 1)
      .some((m) => m.info.role === "assistant" && !m.info.summary)
      ? target
      : undefined
  return unsent(users.at(0)) ?? unsent(users.at(-1))
}

export const apply = Effect.fn("SessionReminders.apply")(function* (input: {
  messages: SessionV1.WithParts[]
  agent: Agent.Info
  session: Session.Info
  memoryPaths?: boolean
  memoryWritable?: boolean
  skills?: readonly { name: string; content: string }[]
  skillCatalog?: readonly Skill.Info[]
  maxDescription?: number
  /** Read only when the status block is due. */
  mcpStatus?: Effect.Effect<Record<string, MCP.Status>>
  plan?: string
  model?: SkillSearchModel
}) {
  const flags = yield* RuntimeFlags.Service
  const fsys = yield* FSUtil.Service
  const sessions = yield* Session.Service
  const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
  if (!userMessage || ignoredOnly(userMessage)) return input.messages
  const hasAssistantAfter = input.messages
    .slice(input.messages.lastIndexOf(userMessage) + 1)
    .some((msg) => msg.info.role === "assistant")

  if (input.memoryPaths) {
    const ctx = yield* InstanceState.context
    const sessionDir = metaDir(input.session.id)
    const target = memoryPathsReminderTarget({
      messages: input.messages,
      sessionID: input.session.id,
      dir: sessionDir,
    })
    if (target) {
      // Hordecode: the line states whether the file exists (MiMo v0.1.12 session/llm.ts:150 names it unconditionally).
      const projectMemoryFile = memoryPath(projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory }))
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: target.info.id,
        sessionID: target.info.sessionID,
        type: "text",
        synthetic: true,
        text: buildMemoryPathsReminderText({
          projectMemoryFile,
          sessionDir,
          projectMemoryExists: yield* fsys.existsSafe(projectMemoryFile),
          writable: input.memoryWritable,
        }),
      })
      target.parts.push(part)
    }
  }

  if (
    skillSearchTriggerEnabled() &&
    !input.session.parentID &&
    input.agent.mode !== "subagent" &&
    !isSkillSearchDisabled(input.model)
  ) {
    const users = input.messages.filter(
      (msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "text" && !part.synthetic),
    )
    const current = users.at(-1)
    const currentHasAssistantReply =
      current !== undefined &&
      input.messages.some((msg) => msg.info.role === "assistant" && msg.info.parentID === current.info.id)
    if (
      current &&
      !currentHasAssistantReply &&
      !current.parts.some(
        (part) =>
          part.type === "text" &&
          part.synthetic === true &&
          part.text.includes(SKILL_SEARCH_REMINDER_MARKER),
      )
    ) {
      const reminder = skillSearchReminder({
        currentUserAt: current.info.time.created,
        previousUserAt: users.at(-2)?.info.time.created,
      })
      if (reminder) {
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: current.info.id,
          sessionID: current.info.sessionID,
          type: "text",
          synthetic: true,
          text: reminder,
        } as SessionV1.TextPart)
        current.parts.push(part)
      }
    }
  }

  // Port of MiMo v0.1.18 session/prompt.ts:2398-2434. The skill
  // catalog is announced in the user turn, never the system prompt: the first
  // reminder is the full catalog, later ones carry only added, changed, and
  // removed skills. Persisted so it survives each step's message reload; an
  // identical rev is not written twice. If compaction drops the reminder from
  // the window, the next turn re-announces the full catalog.
  if (!hasAssistantAfter) {
    let announced: Record<string, string> | undefined
    for (const message of input.messages) {
      if (message.info.role !== "user") continue
      for (const part of message.parts) {
        if (part.type !== "text" || !part.synthetic || part.ignored) continue
        const meta = SkillCatalog.readSkillReminderMeta(part.metadata?.[SkillCatalog.SKILL_REMINDER_METADATA_KEY])
        if (meta) announced = meta.skills
      }
    }
    const current = (input.skillCatalog ?? []).flatMap((skill) =>
      skill.description === undefined
        ? []
        : [
            {
              name: skill.name,
              description: skill.description,
              // Hordecode: a bundled skill lives in a per-version directory, so every upgrade announced all of them
              // again (24K characters). The skill tool names the directory when it loads one.
              location: skill.bundled ? "bundled" : skill.location,
              content: skill.content,
            },
          ],
    )
    const change = SkillCatalog.diffSkillCatalog({ announced, current })
    const rev = change ? SkillCatalog.skillReminderRev(change.meta) : undefined
    const already = userMessage.parts.some((part) => {
      if (part.type !== "text" || !part.synthetic || part.ignored) return false
      const reminder = part.metadata?.["reminder"]
      return (
        !!reminder &&
        typeof reminder === "object" &&
        "key" in reminder &&
        reminder.key === SkillCatalog.SKILL_REMINDER_KEY &&
        "rev" in reminder &&
        reminder.rev === rev
      )
    })
    if (change && !already) {
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        synthetic: true,
        text: SkillCatalog.renderSkillCatalogReminder(change, { maxDescription: input.maxDescription }),
        metadata: {
          [SkillCatalog.SKILL_REMINDER_METADATA_KEY]: change.meta,
          reminder: { key: SkillCatalog.SKILL_REMINDER_KEY, rev },
        },
      } as SessionV1.TextPart)
      userMessage.parts.push(part)
    }
  }

  // General mode-transition reminder. When the active agent differs from
  // the previous assistant turn's agent, inject a synthetic system-reminder
  // naming the new mode, its description, and its available skill namespace.
  // This is data-driven from Agent.Info — no per-mode hardcoded branches.
  const assistantMessage = input.messages.findLast((msg) => msg.info.role === "assistant")
  const previousAgent = assistantMessage?.info.agent
  const currentAgent = input.agent.name
  if (previousAgent && previousAgent !== currentAgent && input.agent.description) {
    const skillsNote = input.agent.skillPipeline
      ? `Available skills: \`${input.agent.skillPipeline}:*\``
      : "All registered skills are available."
    userMessage.parts.push({
      id: PartID.ascending(),
      messageID: userMessage.info.id,
      sessionID: userMessage.info.sessionID,
      type: "text",
      text: `<system-reminder>\nMode switched to **${currentAgent}**: ${input.agent.description}\n${skillsNote}\n</system-reminder>`,
      synthetic: true,
    })
  }

  // Hordecode-own: session status block, full once, then only changes (status-reminder.ts). Injected only before
  // the first answer to this user message so the cached prefix of an ongoing turn is not rewritten.
  if (!hasAssistantAfter && !userMessage.parts.some((p) => p.type === "text" && p.metadata?.[StatusReminder.STATUS_KEY])) {
    const status = yield* Effect.gen(function* () {
      const cfg = yield* Effect.serviceOption(Config.Service)
      const info = cfg._tag === "Some" ? yield* cfg.value.get() : undefined
      const peer = info?.peer?.enabled === true
      // The /advisor toggle is a runtime override, not config; report what the server actually runs.
      const exp = { ...((info?.experimental ?? {}) as Record<string, unknown>) }
      if (exp.advisor) exp.advisor = AdvisorRuntime.apply(exp.advisor as Parameters<typeof AdvisorRuntime.apply>[0])
      const experimental = Object.entries(exp)
        .filter(([, v]) => v !== undefined && v !== false && v !== null)
        // A key with an `enabled` field states ON/OFF, so "set" is not read as "on" or "off".
        .map(([k, v]) => {
          const enabled = typeof v === "object" && v !== null ? (v as { enabled?: unknown }).enabled : undefined
          return typeof enabled === "boolean" ? `${k} (${enabled ? "ON" : "OFF"})` : v === true ? `${k} (ON)` : k
        })
        .sort()
      const q = yield* Effect.serviceOption(Question.Service)
      const neverAsk = q._tag === "Some" ? yield* q.value.neverAsk() : false
      const bg = yield* Effect.serviceOption(BackgroundJob.Service)
      const jobs = bg._tag === "Some"
        ? (yield* bg.value.list()).filter((j) => j.status === "running").map((j) => `${j.id} ${j.title ?? j.type}`)
        : []
      const mcpDown = Object.entries(input.mcpStatus ? yield* input.mcpStatus : {})
        .flatMap(([name, value]) =>
          value.status === "failed"
            ? [`${name} (failed)`]
            : value.status === "needs_auth" || value.status === "needs_client_registration"
              ? [`${name} (needs sign-in: horde mcp auth ${name})`]
              : [],
        )
        .sort()
      return {
        ...(mcpDown.length ? { mcpDown } : {}),
        peer,
        neverAsk,
        jobs: jobs.slice(0, 8),
        depth: subagentDepthLimit(info?.subagent_depth),
        breadth: maxSubagentsLimit(info?.supervisor?.max_subagents),
        agent: input.agent.name,
        self: { id: input.session.id, parent: input.session.parentID ?? undefined },
        // Keys that change how the agent works; hashed, never shown.
        behaviour: Object.fromEntries(
          (["permission", "model", "small_model", "default_agent", "agent", "compaction", "checkpoint", "tools", "instructions", "mcp"] as const).map(
            (k) => [k, Bun.hash(JSON.stringify((info as Record<string, unknown> | undefined)?.[k] ?? null)).toString(36)],
          ),
        ),
        embedding: info?.memory?.embedding === true,
        spend: { tree: info?.limits?.max_cost_usd, daily: info?.limits?.daily_max_cost_usd },
        experimental: experimental.slice(0, 12),
      } satisfies StatusReminder.Status
    }).pipe(Effect.orElseSucceed(() => undefined))
    if (status) {
      // The ask note (peer/note.ts) is display-only on the receiver; its metadata carries question and reply.
      const asks = input.messages.flatMap((m) =>
        m.parts.flatMap((p) => {
          const n = p.type === "text" ? (p.metadata?.["exchange"] as Record<string, unknown> | undefined) : undefined
          if (!n || n["lane"] !== "ask" || n["state"] === "answering" || n["state"] === "running") return []
          return [{ id: String(n["id"]), from: String(n["fromName"] || n["from"]), question: String(n["question"] ?? ""), reply: String(n["reply"] ?? ""), state: String(n["state"]) }]
        }),
      )
      // Rule and decision records written after this session started: loaded at start only by later sessions.
      const announced = StatusReminder.lastAnnounced(input.messages)
      const records = yield* Effect.gen(function* () {
        const ctx = yield* InstanceState.context
        const dir = path.dirname(memoryPath(projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory })))
        const since = input.session.time.created
        const found: { id: string; kind: string; text: string; modified: number }[] = []
        for (const kind of ["rule", "decision"]) {
          const sub = path.join(dir, kind)
          const names = yield* Effect.promise(() => import("fs/promises").then((fs) => fs.readdir(sub)).catch(() => [] as string[]))
          for (const name of names.filter((n) => n.endsWith(".md"))) {
            const file = path.join(sub, name)
            const modified = Bun.file(file).lastModified
            if (modified <= since) continue
            const text = yield* Effect.promise(() => Bun.file(file).text())
            found.push({ id: StatusReminder.recordID(kind, name, text), kind, text, modified })
          }
        }
        return StatusReminder.selectRecords(found, { since, announced: announced?.records ?? [] })
      }).pipe(Effect.orElseSucceed(() => [] as StatusReminder.NewRecord[]))
      const text = StatusReminder.render({ current: status, announced, asks, records })
      if (text) {
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          synthetic: true,
          text,
          metadata: {
            [StatusReminder.STATUS_KEY]: {
              status,
              asks: [...new Set([...(announced?.asks ?? []), ...asks.map((a) => a.id)])],
              records: [...new Set([...(announced?.records ?? []), ...records.map((r) => r.id)])],
            },
          },
        } as SessionV1.TextPart)
        userMessage.parts.push(part)
      }
    }
  }

  // Document-skill auto-attach. MiMo has no dedupe marker (it re-adds each
  // step); Hordecode adds one so updatePart does not stack per loop step.
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:1533-1544
  if (!Flag.HORDECODE_DISABLE_BUILTIN_SKILLS && !Flag.HORDECODE_DISABLE_OFFICIAL_SKILLS) {
    const already = userMessage.parts.some(
      (part) => part.type === "text" && part.synthetic && part.text.includes("office document file(s)"),
    )
    if (!already) {
      const fileCandidates = userMessage.parts.flatMap((part) => {
        if (part.type !== "file") return []
        const filenameFromSource =
          part.source?.type === "file" && part.source.path ? path.basename(part.source.path) : undefined
        return [{ mime: part.mime, filename: part.filename ?? filenameFromSource }]
      })
      const matched = matchDocumentSkills(fileCandidates)
      if (matched.length > 0) {
        const root = builtinSkillRoot()
        const entries = matched.map((skill) => `- ${skill}: ${path.join(root, skill, "SKILL.md")}`).join("\n")
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: documentSkillReminder(entries),
          synthetic: true,
        })
        userMessage.parts.push(part)
      }
    }
  }

  // Free-text skill mentions auto-load the skill body (max 3) and, for two or
  // more mentions, inject the orchestration plan. FORK_DELTA: MiMo v0.1.16
  // session/prompt.ts:1576-1628
  const availableSkills = input.skills ?? []
  if (availableSkills.length > 0) {
    const loaded = new Set(
      userMessage.parts.flatMap((part) => {
        if (part.type !== "text" || !part.synthetic || part.ignored) return []
        return part.text.match(/^<system-reminder>\n<skill_content name="([^"]+)">/)?.[1] ?? []
      }),
    )
    const bodyText = userMessage.parts
      .flatMap((part) => (part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : []))
      .join("\n")
    const stripped = bodyText.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ")
    const mentioned: string[] = []
    const seen = new Set<string>()
    const mentionRe = /(?:^|\s)\/([A-Za-z][A-Za-z0-9_:-]*)(?=[^A-Za-z0-9_:-]|$)/g
    for (const match of stripped.matchAll(mentionRe)) {
      const name = match[1]
      if (!name || seen.has(name)) continue
      if (!availableSkills.some((skill) => skill.name === name)) continue
      seen.add(name)
      mentioned.push(name)
    }
    if (mentioned.length > 0) {
      const MAX_AUTOLOAD = 3
      const toLoad = mentioned.slice(0, MAX_AUTOLOAD)
      const overflow = mentioned.slice(MAX_AUTOLOAD)
      for (const name of toLoad) {
        if (loaded.has(name)) continue
        const info = availableSkills.find((skill) => skill.name === name)
        if (!info) continue
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: skillContentReminder(name, info.content),
          synthetic: true,
        })
        userMessage.parts.push(part)
      }
      const alreadyPlanned = userMessage.parts.some(
        (part) =>
          part.type === "text" &&
          part.synthetic &&
          !part.ignored &&
          part.text.includes("The user has explicitly referenced multiple skills in this message:"),
      )
      if (mentioned.length >= 2 && !alreadyPlanned) {
        const loadedHint =
          toLoad.length > 0 ? `SKILL.md for [${toLoad.join(", ")}] has been auto-loaded above.` : ""
        const overflowHint =
          overflow.length > 0
            ? `SKILL.md for [${overflow.join(", ")}] was not auto-loaded; load each through the current skill tool surface before using it.`
            : ""
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: multiSkillReminder(mentioned, loadedHint, overflowHint),
          synthetic: true,
        })
        userMessage.parts.push(part)
      }
    }
  }

  if (!flags.experimentalPlanMode) {
    if (input.agent.name === "plan") {
      if (assistantMessage?.info.agent === "plan" && input.messages.at(-1) === userMessage) {
        const plan = input.plan ?? Session.plan(input.session, yield* InstanceState.context)
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: planStillActiveReminder(plan),
          synthetic: true,
        })
        userMessage.parts.push(part)
      } else {
        userMessage.parts.push({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: PROMPT_PLAN,
          synthetic: true,
        })
      }
    }
    const wasPlan = input.messages.some((msg) => msg.info.role === "assistant" && msg.info.agent === "plan")
    if (wasPlan && input.agent.name === "build") {
      userMessage.parts.push({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: BUILD_SWITCH,
        synthetic: true,
      })
    }
    return input.messages
  }

  if (input.agent.name !== "plan" && assistantMessage?.info.agent === "plan") {
    const ctx = yield* InstanceState.context
    const plan = Session.plan(input.session, ctx)
    const exists = yield* fsys.existsSafe(plan)
    const part = yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: userMessage.info.id,
      sessionID: userMessage.info.sessionID,
      type: "text",
      text: exists
        ? `${BUILD_SWITCH}\n\nA plan file exists at ${plan}. You should execute on the plan defined within it`
        : BUILD_SWITCH,
      synthetic: true,
    })
    userMessage.parts.push(part)
    return input.messages
  }

  if (input.agent.name !== "plan" || assistantMessage?.info.agent === "plan") {
    if (input.agent.name === "plan" && assistantMessage?.info.agent === "plan" && input.messages.at(-1) === userMessage) {
      const plan = input.plan ?? Session.plan(input.session, yield* InstanceState.context)
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: planStillActiveReminder(plan),
        synthetic: true,
      })
      userMessage.parts.push(part)
    }
    return input.messages
  }

  const ctx = yield* InstanceState.context
  const plan = Session.plan(input.session, ctx)
  const exists = yield* fsys.existsSafe(plan)
  if (!exists) yield* fsys.ensureDir(path.dirname(plan)).pipe(Effect.catch(Effect.die))
  const part = yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: userMessage.info.id,
    sessionID: userMessage.info.sessionID,
    type: "text",
    text: PLAN_MODE.replace("${planInfo}", () =>
      exists
        ? `A plan file already exists at ${plan}. You can read it and make incremental edits using the edit tool.`
        : `No plan file exists yet. You should create your plan at ${plan} using the write tool.`,
    ),
    synthetic: true,
  })
  userMessage.parts.push(part)
  return input.messages
})

export * as SessionReminders from "./reminders"
