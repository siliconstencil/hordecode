import * as Tool from "./tool"
// FORK_DELTA: port of MiMo v0.1.16 packages/cli/src/tool/workflow.txt:1,
// including the deep-research args reference this host normalizes and enriches.
import DESCRIPTION from "./workflow.txt"
import { Effect, Fiber, Schema } from "effect"
import { Config } from "../config/config"
import { ConfigHarness } from "@opencode-ai/core/config/harness"
import { InstanceState } from "../effect/instance-state"
import { workflowRef } from "@opencode-ai/workflow/runtime-ref"
import { BuiltinWorkflow } from "@opencode-ai/workflow/builtin"
import { resolveWorkflowFile } from "@opencode-ai/workflow/resolve"
import { parseMeta } from "@opencode-ai/workflow/meta"
import fs from "fs/promises"
import path from "path"
import { TrustGate } from "../project/trust-gate"
import type { SessionID } from "../session/schema"

const id = "workflow"

function parseWorkflowArgString(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>
  } catch {}
  return { task: raw }
}

function parseArgsAsQuestion(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>
  } catch {}
  return { question: raw }
}

export const Parameters = Schema.Struct({
  operation: Schema.Literals(["list", "run", "status", "wait", "cancel", "resume"]).annotate({
    description: "list | run | status | wait | cancel | resume",
  }),
  name: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description: '(optional) Built-in or saved workflow name (e.g. "deep-research"; saved: .hordecode/workflows/<name>.js).',
    }),
  ),
  script: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "(optional) Inline JS workflow script.",
    }),
  ),
  args: Schema.optional(Schema.Any).annotate({ description: "(optional) JSON args exposed to script." }),
  workspace: Schema.optional(
    Schema.String.annotate({ description: "(optional) Absolute workspace dir for script." }),
  ),
  async: Schema.optional(
    Schema.Boolean.annotate({ description: "(optional) Run in background, return run_id immediately." }),
  ),
  run_id: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).annotate({ description: "Workflow run id. Required for status/wait/cancel/resume." }),
  ),
  timeout_ms: Schema.optional(
    Schema.Number.check(Schema.isInt()).check(Schema.isGreaterThan(0)).annotate({ description: "Optional timeout in ms for wait." }),
  ),
})

type Input = Schema.Schema.Type<typeof Parameters>

// MiMo 0.1.12 tool/workflow.ts:71-85 makes run_id required and timeout_ms
// positive in a strict discriminated union. Our single Effect Schema keeps
// run_id optional (its own operation literal lives in `operation`), so enforce
// the same per-operation contract at execute entry instead of duplicating the
// whole struct as a union.
export function validateWorkflowInput(input: Input): Error | undefined {
  if (input.operation === "list") {
    const extra = ["name", "script", "args", "async", "run_id", "timeout_ms"].filter(
      (key) => input[key as keyof Input] !== undefined,
    )
    if (extra.length > 0) return new Error(`workflow list: ${extra.join(", ")} do not apply to list.`)
    return
  }
  if (input.operation !== "run") {
    if (!input.run_id || input.run_id.length === 0) {
      return new Error(`workflow ${input.operation}: run_id is required and must be non-empty.`)
    }
    const runOnly = ["name", "script", "args", "workspace", "async"].filter((key) => input[key as keyof Input] !== undefined)
    if (runOnly.length > 0) {
      return new Error(`workflow ${input.operation}: ${runOnly.join(", ")} only apply to run.`)
    }
    if (input.operation !== "wait" && input.timeout_ms !== undefined) {
      return new Error(`workflow ${input.operation}: timeout_ms only applies to wait.`)
    }
    return
  }
  if (input.run_id !== undefined) {
    return new Error("workflow run: run_id only applies to status, wait, cancel, and resume.")
  }
  if (input.timeout_ms !== undefined) {
    return new Error("workflow run: timeout_ms only applies to wait.")
  }
  if (input.name && input.script) {
    return new Error("workflow run: provide either `name` (a built-in) or `script` (inline), not both.")
  }
  if (!input.name && !input.script) {
    return new Error("workflow run requires either `name` (a built-in) or `script` (inline).")
  }
  return
}

type TranscriptEntry = { kind: "phase" | "log"; text: string }
type Metadata = {
  runID: string
  status: string
  transcript?: TranscriptEntry[]
  counters?: { running: number; succeeded: number; failed: number }
  currentPhase?: string
}

const TRANSCRIPT_HEAD = 40
const TRANSCRIPT_TAIL = 160
function capTranscript(t: readonly TranscriptEntry[]): TranscriptEntry[] {
  if (t.length <= TRANSCRIPT_HEAD + TRANSCRIPT_TAIL + 1) return t.slice()
  const omitted = t.length - TRANSCRIPT_HEAD - TRANSCRIPT_TAIL
  return [
    ...t.slice(0, TRANSCRIPT_HEAD),
    { kind: "log" as const, text: `...(${omitted} lines omitted)` },
    ...t.slice(t.length - TRANSCRIPT_TAIL),
  ]
}

function renderWorkflowCatalog(): string {
  const list = BuiltinWorkflow.list()
  if (list.length === 0) return ""
  const entries = list.map((w) => {
    const phases = w.phases?.length ? "\n  Phases: " + w.phases.map((p) => p.title).join(" → ") : ""
    const when = w.whenToUse ? `\n  When to use: ${w.whenToUse}` : ""
    return `- ${w.name}: ${w.description}${when}${phases}`
  })
  return [
    "",
    "## Built-in workflows",
    'These named workflows are available via operation "run" with `name`. When a request matches one, invoke it instead of writing a script from scratch:',
    "",
    ...entries,
    "",
    'Invoke a built-in: workflow({ operation: "run", name: "deep-research", args: "<the refined request>" })',
  ].join("\n")
}

// A non-git project carries worktree "/"; the instance directory is its root (tool/shell.ts:772).
// start keeps the caller's workspace so nearest-first wins, stop stays the project root.
export function namedWorkflowRoots(workspace: string | undefined, instance: { worktree: string; directory: string }) {
  const stop = instance.worktree === "/" ? instance.directory : instance.worktree
  return { start: workspace ?? stop, stop }
}

// Built-ins win on a name clash. Saved-name lookup reuses the runtime's child-workflow
// resolver (workflow/src/resolve.ts), so both paths share search order and name rules.
export async function lookupNamedWorkflow(name: string, start: string, stop: string): Promise<string | null> {
  const builtin = BuiltinWorkflow.get(name)
  if (builtin) return builtin.script
  const file = await resolveWorkflowFile(name, start, stop)
  if (!file) return null
  // K5: a workflow file is a code origin; it loads iff mayRunFrom its path.
  if (!TrustGate.mayRunFrom(file)) {
    TrustGate.warnDenied(file)
    return null
  }
  return Bun.file(file).text()
}

// Hordecode-own (no list operation in MiMo 0.1.12 tool/workflow.ts:36-85): agents asked to "list workflows"
// called a missing operation. One line per runnable name: built-ins first, then saved project workflows
// (nearest directory wins, a built-in name shadows a saved one), each with the first sentence of its purpose.
// A saved file is read only as data (parseMeta), and one the trust gate would not run is left out.
function firstSentence(text: string): string {
  const line = text.replace(/\s+/g, " ").trim()
  const end = line.search(/[.!?](\s|$)/)
  const cut = end >= 0 ? line.slice(0, end + 1) : line
  return cut.length > 160 ? cut.slice(0, 157) + "..." : cut
}

type NamedWorkflow = { name: string; purpose: string; source: "built-in" | "saved" }

export async function listNamedWorkflows(start: string, stop: string): Promise<NamedWorkflow[]> {
  const out: NamedWorkflow[] = BuiltinWorkflow.list().map((w) => ({
    name: w.name,
    purpose: firstSentence(w.description),
    source: "built-in",
  }))
  const seen = new Set(out.map((w) => w.name))
  let current = start
  for (;;) {
    for (const sub of [".hordecode/workflows", ".claude/workflows"]) {
      const dir = path.join(current, sub)
      const files = await fs.readdir(dir).catch(() => [] as string[])
      for (const file of files.filter((f) => f.endsWith(".js")).sort()) {
        const name = file.slice(0, -3)
        if (seen.has(name) || !/^[A-Za-z0-9._-]+$/.test(name)) continue
        // Nearest file owns the name, as in resolveWorkflowFile: an untrusted nearest file hides a higher one.
        seen.add(name)
        const full = path.join(dir, file)
        if (!TrustGate.mayRunFrom(full)) continue
        const parsed = parseMeta(await Bun.file(full).text().catch(() => ""))
        out.push({ name, purpose: parsed.ok ? firstSentence(parsed.meta.description) : "(no valid meta description)", source: "saved" })
      }
    }
    if (current === stop) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return out
}

export const waitWithAbort = <A, E, R>(input: {
  wait: Effect.Effect<A, E, R>
  cancel: Effect.Effect<void, never, R>
  signal: AbortSignal
}): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    if (input.signal.aborted) return input.cancel.pipe(Effect.andThen(input.wait))
    return Effect.raceFirst(
      input.wait,
      Effect.callback<void>((resume) => {
        const onAbort = () => resume(Effect.void)
        input.signal.addEventListener("abort", onAbort, { once: true })
        return Effect.sync(() => input.signal.removeEventListener("abort", onAbort))
      }).pipe(
        Effect.flatMap(() => input.cancel),
        Effect.andThen(input.wait),
      ),
    )
  })

export const WorkflowTool = Tool.define<typeof Parameters, Metadata, Config.Service>(
  id,
  Effect.gen(function* () {
    const config = yield* Config.Service

    const requireRuntime = () => {
      const runtime = workflowRef.current
      if (!runtime) {
        return Effect.fail(new Error("Workflow runtime unavailable"))
      }
      return Effect.succeed(runtime)
    }

    const enrichHarnessArgs = (raw: unknown) =>
      Effect.gen(function* () {
        const ctx = yield* InstanceState.context
        const cfg = yield* config.get()
        const harnessCfg = (cfg as unknown as { harness?: unknown }).harness
        // Non-git projects carry worktree "/"; anchor to the instance directory (tool/shell.ts:772).
        const root = ctx.worktree === "/" ? ctx.directory : ctx.worktree
        const docs = ConfigHarness.resolveDocsDir(root, harnessCfg as never)
        const base =
          typeof raw === "object" && raw !== null
            ? (raw as Record<string, unknown>)
            : typeof raw === "string"
              ? parseWorkflowArgString(raw)
              : {}
        return { ...base, _harnessDocsDir: docs }
      })

    // Inject dir (workspace root) + today (host date): scripts write into a real
    // workspace and get a deterministic date since the sandbox neuters Date.
    const enrichDeepResearchArgs = (raw: unknown, workspace?: string) =>
      Effect.gen(function* () {
        const ctx = yield* InstanceState.context
        const resolvedWorkspace = workspace ?? (ctx.worktree === "/" ? ctx.directory : ctx.worktree)
        const base =
          typeof raw === "object" && raw !== null
            ? { ...(raw as Record<string, unknown>) }
            : typeof raw === "string"
              ? parseArgsAsQuestion(raw)
              : {}
        if (!base.dir) base.dir = resolvedWorkspace
        if (!base.today) base.today = new Date().toISOString().slice(0, 10)
        if (!base.runId) base.runId = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14) + "-" + crypto.randomUUID().slice(0, 8)
        return base
      })

    const run = (input: Input, ctx: Tool.Context) =>
      Effect.gen(function* () {
        // MiMo 0.1.12 tool/workflow.ts:71-85,201-206: every non-run operation
        // needs a run_id, and run needs exactly one of name/script. Validate
        // before resolving the runtime so a malformed call reports the contract
        // violation, not an unavailable runtime.
        const invalid = validateWorkflowInput(input)
        if (invalid) return yield* Effect.fail(invalid)

        if (input.operation === "list") {
          const roots = namedWorkflowRoots(input.workspace, yield* InstanceState.context)
          const list = yield* Effect.promise(() => listNamedWorkflows(roots.start, roots.stop))
          const lines = list.map((w) => `- ${w.name} (${w.source}): ${w.purpose}`)
          return {
            title: `workflow list (${list.length})`,
            output: lines.length
              ? lines.join("\n") + '\n\nRun one with workflow({ operation: "run", name: "<name>", args: ... }).'
              : "No workflows found.",
            metadata: { runID: "", status: "listed" },
          }
        }
        const runtime = yield* requireRuntime()

        if (input.operation === "run") {
          const instance = yield* InstanceState.context
          const roots = namedWorkflowRoots(input.workspace, instance)
          const script = input.name
            ? yield* Effect.tryPromise({
                try: () => lookupNamedWorkflow(input.name!, roots.start, roots.stop),
                catch: (e) => (e instanceof Error ? e : new Error(String(e))),
              })
            : input.script
          if (!script) {
            const known = BuiltinWorkflow.list()
              .map((w) => w.name)
              .join(", ")
            return yield* Effect.fail(
              new Error(
                `Unknown workflow "${input.name}". Looked for a built-in and for .hordecode/workflows/${input.name}.js and .claude/workflows/${input.name}.js. Known built-ins: ${known || "(none)"}.`,
              ),
            )
          }
          const cfg = yield* config.get()
          // interactive: whether a human is attached to this turn (computed by
          // decideAskRouting in SessionTools.resolve -- same routing ctx.ask uses).
          // The workflow runtime's up-front meta.permissions manifest ask fails
          // CLOSED when interactive is false; the tool must forward the real value
          // or a foreground TUI launch could never prompt (agents auto-denied).
          const started = yield* runtime.start({
            script,
            sessionID: ctx.sessionID as SessionID,
            parentSupervisorID: ctx.supervisorID ?? "main",
            args:
              input.name === "harness"
                ? yield* enrichHarnessArgs(input.args)
                : input.name === "deep-research"
                  ? yield* enrichDeepResearchArgs(input.args, input.workspace)
                  : input.args,
            workspace: input.workspace,
            maxConcurrentAgents: cfg.workflow?.maxConcurrentAgents,
            scriptDeadlineMs: cfg.workflow?.scriptDeadlineMs,
            notifyOnTerminal: input.async === true,
            interactive: ctx.interactive,
          })
          const runID = started.runID
          const label = input.name ?? "inline"

          if (input.async === true) {
            return { title: "workflow started", output: `Background run_id: ${runID}`, metadata: { runID, status: "running" as const } }
          }

          yield* ctx.metadata({ metadata: { runID, status: "running" as const, transcript: [] } })

          let lastLen = 0
          let lastCounters = ""
          const flushFiber = yield* Effect.forkScoped(
            Effect.gen(function* () {
              while (true) {
                yield* Effect.sleep("250 millis")
                const t = yield* runtime.transcript({ runID })
                const s = yield* runtime.status({ runID })
                const counters = { running: s.running, succeeded: s.succeeded, failed: s.failed }
                const countersKey = `${counters.running}/${counters.succeeded}/${counters.failed}`
                if (t.length === lastLen && countersKey === lastCounters) continue
                lastLen = t.length
                lastCounters = countersKey
                yield* ctx.metadata({
                  metadata: {
                    runID, status: "running" as const,
                    transcript: capTranscript(t), counters,
                    ...(s.currentPhase !== undefined ? { currentPhase: s.currentPhase } : {}),
                  },
                })
              }
            }),
          )

          const outcome = yield* waitWithAbort({
            wait: runtime.wait({ runID }),
            cancel: runtime.cancel({ runID, reason: "abort" }),
            signal: ctx.abort,
          })
          yield* Fiber.interrupt(flushFiber)

          const finalStatus = yield* runtime.status({ runID })
          const finalTranscript = capTranscript(yield* runtime.transcript({ runID }))
          const lines = finalTranscript.map((e) => (e.kind === "phase" ? `> ${e.text}` : `  ${e.text}`))

          if (outcome.status === "completed") {
            // Same words as the message of a background run (workflow/src/runtime.ts).
            const failedSteps = finalStatus.failed
              ? `Failed steps: ${finalStatus.failed}${finalStatus.timedOut ? ` (${finalStatus.timedOut} timed out)` : ""}\n`
              : ""
            const result = JSON.stringify(outcome.result ?? null)
            const truncated = result.length > 4000 ? result.slice(0, 4000) + " ...(truncated)" : result
            return { title: `workflow ${label} completed`, output: (lines.length ? lines.join("\n") + "\n\n" : "") + `Result: ${truncated}\n${failedSteps}run_id: ${runID}`, metadata: { runID, status: "completed" as const, transcript: finalTranscript, counters: { running: finalStatus.running, succeeded: finalStatus.succeeded, failed: finalStatus.failed }, currentPhase: finalStatus.currentPhase } }
          }
          if (outcome.status === "failed" || outcome.status === "timedout") {
            return { title: `workflow ${label} failed`, output: (lines.length ? lines.join("\n") + "\n\n" : "") + `Error: ${outcome.error}\nrun_id: ${runID}`, metadata: { runID, status: "failed" as const, transcript: finalTranscript, counters: { running: finalStatus.running, succeeded: finalStatus.succeeded, failed: finalStatus.failed }, currentPhase: finalStatus.currentPhase } }
          }
          return { title: `Workflow ${label} cancelled`, output: (lines.length ? lines.join("\n") + "\n\n" : "") + `Cancelled.\nrun_id: ${runID}`, metadata: { runID, status: "cancelled" as const, transcript: finalTranscript, counters: { running: finalStatus.running, succeeded: finalStatus.succeeded, failed: finalStatus.failed }, currentPhase: finalStatus.currentPhase } }
        }
        if (input.operation === "status") {
          const snapshot = yield* runtime.status({ runID: input.run_id! })
          return { title: `workflow ${snapshot.status}`, output: JSON.stringify(snapshot), metadata: { runID: input.run_id!, status: snapshot.status || "unknown" } }
        }
        if (input.operation === "wait") {
          const outcome = yield* runtime.wait({ runID: input.run_id!, timeoutMs: input.timeout_ms })
          // A failed step gives the script null and the run still completes, so the counts belong to the outcome.
          const { failed, timedOut } = yield* runtime.status({ runID: input.run_id! })
          const counts = failed ? { failedSteps: failed, ...(timedOut ? { timedOutSteps: timedOut } : {}) } : {}
          return { title: `workflow ${outcome.status}`, output: JSON.stringify({ ...outcome, ...counts }), metadata: { runID: input.run_id!, status: outcome.status || "unknown" } }
        }
        if (input.operation === "cancel") {
          const before = yield* runtime.status({ runID: input.run_id! })
          if (before.status !== "running" || before.note)
            return {
              title: "workflow not cancelled",
              output: `Nothing was cancelled: ${input.run_id} is ${before.status}.${before.note ? ` ${before.note}` : ""}`,
              metadata: { runID: input.run_id!, status: before.status },
            }
          yield* runtime.cancel({ runID: input.run_id! })
          const where = before.currentPhase ? ` in phase "${before.currentPhase}"` : ""
          const output = `Cancelled ${input.run_id}: ${before.running} running step(s) stopped${where}, ${before.succeeded} finished before; no further step starts.`
          return { title: "workflow cancelled", output, metadata: { runID: input.run_id!, status: "cancelled" as const } }
        }
        if (input.operation === "resume") {
          const resumed = yield* runtime.resume({ runID: input.run_id! })
          return { title: resumed.resumed ? "workflow resumed" : "workflow not resumable", output: JSON.stringify(resumed), metadata: { runID: input.run_id!, status: resumed.resumed ? ("running" as const) : ("completed" as const) } }
        }
        throw new Error(`unhandled workflow operation: ${input.operation}`)
      })

    const catalog = renderWorkflowCatalog()

    return {
      description: DESCRIPTION + catalog,
      parameters: Parameters,
      // MiMo 0.1.12 tool/workflow.ts:36-85 uses z.strictObject: unknown keys are
      // a caller error, never silently stripped. Effect's default is "ignore",
      // so opt this tool into the strict decode explicitly.
      parseOptions: { onExcessProperty: "error" },
      execute: (input: Input, ctx: Tool.Context) =>
        run(input, ctx).pipe(Effect.scoped, Effect.orDie),
    }
  }),
)
