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
import PLAN_MODE from "./prompt/plan-mode.txt"
import { Flag } from "@opencode-ai/core/flag/flag"
import { builtinSkillRoot, matchDocumentSkills } from "@opencode-ai/skill/builtin/extract"
import { documentSkillReminder } from "@opencode-ai/core/session/prompt/reminder-texts"
import { multiSkillReminder, planStillActiveReminder, skillContentReminder } from "./reminder-texts"

// FORK_DELTA: MEMPORT port of MiMo v0.1.16 session/prompt.ts:212-253. The real project
// and session paths ride one user message per context window; the system-prompt block
// keeps the placeholders so it stays byte-stable across projects and sessions.
export const SESSION_MEMORY_DIR_MARKER = "Current session memory directory:"

// FORK_DELTA: MiMo v0.1.16 has no per-window environment reminder; Hordecode logs the
// live environment once per context window. The system-prompt env block stays in place.
export const SESSION_ENVIRONMENT_MARKER = "Session environment:"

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

export function buildMemoryPathsReminderText(input: { projectMemoryFile: string; sessionDir: string }): string {
  return [
    "<system-reminder>",
    "Memory paths for this conversation — the real values of `<project_id>` and `<session_id>` in the Memory system instructions:",
    `- Project memory: ${input.projectMemoryFile}`,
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

export function buildEnvironmentReminderText(input: {
  directory: string
  worktree: string
  vcs: string | undefined
  platform: string
  date: string
}): string {
  return [
    "<system-reminder>",
    SESSION_ENVIRONMENT_MARKER,
    `- Working directory: ${input.directory}`,
    `- Workspace root folder: ${input.worktree}`,
    `- Is directory a git repo: ${input.vcs === "git" ? "yes" : "no"}`,
    `- Platform: ${input.platform}`,
    `- Today's date: ${input.date}`,
    "</system-reminder>",
  ].join("\n")
}

export function environmentReminderTarget(input: {
  messages: readonly SessionV1.WithParts[]
  sessionID: string
  marker: string
}): SessionV1.WithParts | undefined {
  const users = input.messages.filter(
    (m) => m.info.role === "user" && m.info.sessionID === input.sessionID && !ignoredOnly(m),
  )
  if (users.some((m) => hasSyntheticReminder(m.parts, input.marker))) return undefined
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
  skills?: readonly { name: string; content: string }[]
  plan?: string
}) {
  const flags = yield* RuntimeFlags.Service
  const fsys = yield* FSUtil.Service
  const sessions = yield* Session.Service
  const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
  if (!userMessage || ignoredOnly(userMessage)) return input.messages

  if (input.memoryPaths) {
    const ctx = yield* InstanceState.context
    const sessionDir = metaDir(input.session.id)
    const target = memoryPathsReminderTarget({
      messages: input.messages,
      sessionID: input.session.id,
      dir: sessionDir,
    })
    if (target) {
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: target.info.id,
        sessionID: target.info.sessionID,
        type: "text",
        synthetic: true,
        text: buildMemoryPathsReminderText({
          projectMemoryFile: memoryPath(projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory })),
          sessionDir,
        }),
      })
      target.parts.push(part)
    }
    const envTarget = environmentReminderTarget({
      messages: input.messages,
      sessionID: input.session.id,
      marker: SESSION_ENVIRONMENT_MARKER,
    })
    if (envTarget) {
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: envTarget.info.id,
        sessionID: envTarget.info.sessionID,
        type: "text",
        synthetic: true,
        text: buildEnvironmentReminderText({
          directory: ctx.directory,
          worktree: ctx.worktree,
          vcs: ctx.project.vcs,
          platform: process.platform,
          date: new Date().toDateString(),
        }),
      })
      envTarget.parts.push(part)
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
