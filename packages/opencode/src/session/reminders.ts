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

// FORK_DELTA: MEMPORT port of MiMo v0.1.16 session/prompt.ts:212-253. The real project
// and session paths ride one user message per context window; the system-prompt block
// keeps the placeholders so it stays byte-stable across projects and sessions.
export const SESSION_MEMORY_DIR_MARKER = "Current session memory directory:"

/** True when `parts` already carries a non-ignored synthetic text reminder containing `marker`. */
export function hasSyntheticReminder(parts: readonly SessionV1.Part[], marker: string): boolean {
  return parts.some((p) => p.type === "text" && p.synthetic === true && !p.ignored && p.text.includes(marker))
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
  const users = input.messages.filter((m) => m.info.role === "user" && m.info.sessionID === input.sessionID)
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
}) {
  const flags = yield* RuntimeFlags.Service
  const fsys = yield* FSUtil.Service
  const sessions = yield* Session.Service
  const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
  if (!userMessage) return input.messages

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

  if (!flags.experimentalPlanMode) {
    if (input.agent.name === "plan") {
      userMessage.parts.push({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: PROMPT_PLAN,
        synthetic: true,
      })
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

  if (input.agent.name !== "plan" || assistantMessage?.info.agent === "plan") return input.messages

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
