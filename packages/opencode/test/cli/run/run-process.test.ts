// Subprocess integration tests for `opencode run` (non-interactive mode).
// These exercise the real CLI binary against a TestLLMServer running in the
// same process. See `test/lib/cli-process.ts` for the harness — each test uses
// `opencode.run(message, opts?)` to spawn `bun src/index.ts run ...` with
// `OPENCODE_CONFIG_CONTENT` providing the test provider config inline.
import { describe, expect } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { awaitWithTimeout, pollWithTimeout } from "../../lib/effect"
import { reply } from "../../lib/llm-server"
import { cliIt } from "../../lib/cli-process"
import { testProviderConfig } from "../../lib/test-provider"

describe("opencode run (non-interactive subprocess)", () => {
  // Happy path: prompt completes, output reaches stdout, process exits 0.
  // If this fails, all the others likely will too — debug here first.
  cliIt.concurrent(
    "a rate limit wait is said on stderr, stdout stays the answer",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.error(429, { error: { message: "slow down" } }, { "retry-after": "2" })
        yield* llm.text("after the wait")
        const result = yield* opencode.run("say hi", { timeoutMs: 55_000 })
        opencode.expectExit(result, 0)
        expect(result.stderr).toMatch(/Waiting [0-9]+ s, then trying again \(attempt 1\): /)
        expect(result.stdout).toContain("after the wait")
        expect(result.stdout).not.toContain("Waiting")
      }),
    60_000,
  )

  cliIt.concurrent(
    "exits 0 and writes the response to stdout on a successful prompt",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("hello from the test llm")
        const result = yield* opencode.run("say hi")
        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("hello from the test llm\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "warns on an unknown top-level config key without failing the run",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("hello from the test llm")
        const result = yield* opencode.run("say hi", {
          env: {
            OPENCODE_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              not_a_real_key: true,
            }),
          },
        })
        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("hello from the test llm\n")
        expect(result.stderr).toContain("unknown configuration key")
        expect(result.stderr).toContain("not_a_real_key")
      }),
    60_000,
  )

  cliIt.concurrent(
    "warns on stderr when a local MCP server fails to start",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("hello from the test llm")
        const result = yield* opencode.run("say hi", {
          env: {
            OPENCODE_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              mcp: {
                bogus: {
                  type: "local",
                  command: ["/nonexistent/bogus-mcp-server"],
                },
              },
            }),
          },
        })
        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("hello from the test llm\n")
        expect(result.stderr).toContain("bogus")
        expect(result.stderr).toContain("MCP")
        expect(result.stderr.split("\n").filter((line) => line.includes("bogus"))).toHaveLength(1)
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints each completed text part in order around a tool continuation",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("  before tool  ").tool("bash", {
            command: "printf tool-output",
            description: "Print deterministic output",
          }),
        )
        yield* llm.text("  after tool  ")

        const result = yield* opencode.run("use a tool", {
          extraArgs: ["--dangerously-skip-permissions"],
        })

        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("before tool\nafter tool\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints reasoning before text only with --thinking",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.reason("  considering  ", { text: "  answer  " })
        const thinking = yield* opencode.run("think", { extraArgs: ["--thinking"] })
        opencode.expectExit(thinking, 0)
        expect(thinking.stdout).toBe("Thinking: considering\nanswer\n")

        yield* llm.reason("hidden", { text: "visible" })
        const plain = yield* opencode.run("think again")
        opencode.expectExit(plain, 0)
        expect(plain.stdout).toBe("visible\n")
      }),
    60_000,
  )

  // Regression for #27371: an unknown model used to hang the process forever
  // waiting on a session.status === idle event that never arrived. The fix
  // makes the SDK call surface an error promptly so the process exits nonzero.
  // We assert nonzero exit AND wall-clock under the harness timeout — a hang
  // would expire the timeout and produce a different (signal-killed) failure.
  // Keep competing CLI startups out of this wall-clock assertion on busy CI runners.
  cliIt.live(
    "exits nonzero promptly when the model is unknown (regression for #27371)",
    ({ opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("say hi", {
          model: "test/nonexistent-model",
          timeoutMs: 15_000,
        })
        expect(result.exitCode).not.toBe(0)
        expect(result.durationMs).toBeLessThan(15_000)
      }),
    30_000,
  )

  // The test provider's SSE error item is interpreted by the SDK as an unknown
  // finish, not a fatal provider/session error. Unknown finishes should continue
  // the prompt loop so a subsequent response can complete the run.
  cliIt.concurrent(
    "unknown stream finish preserves partial output and continues",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial response").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.fail("upstream provider exploded mid-stream")
        yield* llm.text("recovered")
        const result = yield* opencode.run("trigger midstream error", { timeoutMs: 30_000 })
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toBe("partial response\nrecovered\n")
        expect(result.stderr).not.toContain("upstream provider exploded mid-stream")
      }),
    60_000,
  )

  // --format json puts one JSON object per line on stdout for each emitted
  // event. Consumers (CI scripts, tooling) parse this stream. Asserts the
  // shape so a future event-emit change has to update this expectation.
  cliIt.concurrent(
    "--format json emits parseable line-delimited JSON to stdout",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("structured output")
        const result = yield* opencode.run("say hi", { format: "json" })
        opencode.expectExit(result, 0)

        const events = opencode.parseJsonEvents(result.stdout)
        expect(events.length).toBeGreaterThan(0)
        for (const evt of events) {
          expect(typeof evt.type).toBe("string")
          expect(typeof evt.sessionID).toBe("string")
        }
        expect(events.map((event) => event.type)).toEqual(["step_start", "text", "step_finish"])
        expect(events.map(({ timestamp: _, sessionID: __, ...event }) => event)).toEqual([
          { type: "step_start", part: expect.objectContaining({ type: "step-start" }) },
          {
            type: "text",
            part: expect.objectContaining({ type: "text", text: "structured output" }),
          },
          { type: "step_finish", part: expect.objectContaining({ type: "step-finish" }) },
        ])
        expect(result.stdout.endsWith("\n")).toBe(true)
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.length > 0),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json emits a pure error record for a rejected prompt request",
    ({ opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("use an unknown model", {
          model: "test/nonexistent-model",
          format: "json",
        })

        expect(result.exitCode).not.toBe(0)
        const events = opencode.parseJsonEvents(result.stdout)
        expect(events.map((event) => event.type)).toEqual(["error"])
        expect(events[0]).toEqual({
          type: "error",
          timestamp: expect.any(Number),
          sessionID: expect.any(String),
          error: expect.any(Object),
        })
        expect(result.stdout.split("\n").filter(Boolean)).toHaveLength(1)
      }),
    30_000,
  )

  cliIt.concurrent(
    "--format json preserves reasoning, tool, and continuation ordering",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().reason("reasoning").text("before").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.text("after")

        const result = yield* opencode.run("exercise json records", {
          format: "json",
          extraArgs: ["--thinking", "--dangerously-skip-permissions"],
        })

        expect(result.exitCode).toBe(0)
        const events = opencode.parseJsonEvents(result.stdout)
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "reasoning",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events.find((event) => event.type === "reasoning")?.part).toEqual(
          expect.objectContaining({ type: "reasoning", text: "reasoning" }),
        )
        expect(events.find((event) => event.type === "tool_use")?.part).toEqual(
          expect.objectContaining({
            type: "tool",
            tool: "bash",
            state: expect.objectContaining({ status: "completed" }),
          }),
        )
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.startsWith("{")),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json records an unknown stream finish and continuation",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial json").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.fail("provider failed")
        yield* llm.text("recovered")
        const result = yield* opencode.run("fail after output", { format: "json" })

        const events = opencode.parseJsonEvents(result.stdout)
        expect(result.exitCode).toBe(0)
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "step_finish",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events[1]?.part).toEqual(expect.objectContaining({ type: "text", text: "partial json" }))
        expect(events[5]?.part).toEqual(expect.objectContaining({ type: "step-finish", reason: "unknown" }))
        expect(events[7]?.part).toEqual(expect.objectContaining({ type: "text", text: "recovered" }))
        expect(events.at(-1)?.part).toEqual(expect.objectContaining({ type: "step-finish", reason: "stop" }))
      }),
    60_000,
  )

  cliIt.concurrent(
    "rejects requested permissions by default and allows them with the dangerous flag",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.tool("bash", { command: "rm -f denied-file", description: "Remove a test file" })
        yield* llm.text("continued after rejection")
        const denied = yield* opencode.run("request permission", { permission: { bash: "ask" } })
        opencode.expectExit(denied, 0)
        expect(denied.stderr).toContain("permission requested: bash")
        // Fork delta (upstream 1.19.6 expects empty stdout: the bare reject ended the step): the refusal is
        // returned to the model as a correction, so the turn continues and the command still never runs.
        expect(denied.stdout).toContain("continued after rejection")
        expect(yield* Effect.promise(() => Bun.file(`${home}/denied-file`).exists())).toBe(false)

        yield* llm.reset
        yield* llm.tool("bash", { command: "printf allowed-file", description: "Print a test marker" })
        yield* llm.text("continued after approval")
        const allowed = yield* opencode.run("request permission", {
          permission: { bash: "ask" },
          extraArgs: ["--dangerously-skip-permissions"],
        })
        opencode.expectExit(allowed, 0)
        expect(allowed.stderr).not.toContain("permission requested: bash")
        expect(allowed.stdout).toContain("continued after approval")

        yield* llm.reset
        yield* llm.tool("bash", { command: "rm -f forced-file", description: "Remove a forced file" })
        yield* llm.text("continued after forced rejection")
        const forced = yield* opencode.run("request forced permission", {
          permission: { bash: "ask" },
          extraArgs: ["--dangerously-skip-permissions"],
        })
        opencode.expectExit(forced, 0)
        expect(forced.stderr).toContain("forced ask cannot be auto-approved")
        expect(yield* Effect.promise(() => Bun.file(`${home}/forced-file`).exists())).toBe(false)

        yield* llm.reset
        yield* llm.tool("bash", { command: "touch explicitly-denied", description: "Create a denied marker" })
        yield* llm.text("continued after explicit denial")
        const explicitlyDenied = yield* opencode.run("request denied permission", {
          permission: { bash: "deny" },
          extraArgs: ["--dangerously-skip-permissions"],
        })
        opencode.expectExit(explicitlyDenied, 0)
        expect(explicitlyDenied.stdout).toContain("continued after explicit denial")
        expect(yield* Effect.promise(() => Bun.file(`${home}/explicitly-denied`).exists())).toBe(false)
      }),
    60_000,
  )

  cliIt.live(
    "two parallel asks in one reply are both refused as corrections and the turn continues",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply()
            .tool("bash", { command: "touch parallel-a", description: "Create marker a" })
            .tool("bash", { command: "touch parallel-b", description: "Create marker b" }, 1),
        )
        yield* llm.text("continued after parallel rejections")
        const denied = yield* opencode.run("request two permissions", { permission: { bash: "ask" } })
        opencode.expectExit(denied, 0)
        expect(denied.stderr).toContain("permission requested: bash")
        expect(denied.stdout).toContain("continued after parallel rejections")
        expect(yield* Effect.promise(() => Bun.file(`${home}/parallel-a`).exists())).toBe(false)
        expect(yield* Effect.promise(() => Bun.file(`${home}/parallel-b`).exists())).toBe(false)
      }),
    60_000,
  )

  cliIt.live(
    "attach mode sends client-local file contents without a shared path",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const source = `${home}/client-only.txt`
        const sentinel = "client-only attachment sentinel"
        yield* Effect.promise(() => Bun.write(source, sentinel))
        yield* llm.text("attachment received")
        const server = yield* opencode.serve()

        const result = yield* opencode.run("read the attachment", {
          extraArgs: ["--attach", server.url, `--file=${source}`, "--"],
        })

        opencode.expectExit(result, 0)
        const input = JSON.stringify(yield* llm.inputs)
        expect(input).toContain(sentinel)
        expect(input).not.toContain(`file://${source}`)
      }),
    60_000,
  )

  cliIt.concurrent(
    "attach mode rejects local directories before prompt admission",
    ({ home, opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("read the directory", {
          extraArgs: ["--attach", "http://127.0.0.1:1", `--file=${home}`, "--"],
        })

        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("Cannot attach local directory without a shared filesystem")
      }),
    30_000,
  )

  cliIt.live(
    "SIGINT interrupts an active non-interactive run without leaking the process",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.hang
        const run = yield* opencode.startRun("wait forever")
        yield* llm.wait(1)
        run.interrupt()
        const result = yield* run.result

        expect(result.exitCode).not.toBe(0)
        expect(result.durationMs).toBeLessThan(30_000)
      }),
    30_000,
  )

  for (const [target, signal, expectedCode] of [
    ["pid", "SIGINT", 130],
    ["pid", "SIGTERM", 143],
    ["group", "SIGINT", 130],
    ["group", "SIGTERM", 143],
    ["timeout", "SIGINT", 130],
    ["timeout", "SIGTERM", 143],
  ] as const) {
    cliIt.live(
      `${target} ${signal} aborts a running bash tool: child group dead, part interrupted, run state settled`,
      ({ home, llm, opencode }) =>
        Effect.gen(function* () {
          const shellPidFile = path.join(home, `tool-shell-${target}-${signal}.pid`)
          const sleepPidFile = path.join(home, `tool-sleep-${target}-${signal}.pid`)
          const lockFile = path.join(home, `tool-db-lock-${target}-${signal}.ready`)
          // Root cause. Holding BEGIN IMMEDIATE on
          // the run's own hordecode-test.db blocks the single Bun JS thread through synchronous
          // legacy SQLite busy waits, starving signal cleanup; lock a separate scratch DB in the
          // fixture home instead so cleanup still runs while a child holds an external write lock.
          const lockDbFile = path.join(home, `tool-db-lock-${target}-${signal}.db`)
          const dbFile = path.join(home, "hordecode-test.db")
          yield* llm.push(
            reply().text("running a slow tool").tool("bash", {
              command: `printf '%s' $$ > '${shellPidFile}'; bun -e 'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1]); db.exec("BEGIN IMMEDIATE"); await Bun.write(process.argv[2], "locked"); await Bun.sleep(15000); db.query("SELECT 1").get()' '${lockDbFile}' '${lockFile}' & echo $! > '${sleepPidFile}'; wait`,
              description: "Run a long sleep while holding a database write lock to exercise signal cleanup",
            }),
          )
          const run = yield* opencode.startRun("run a slow tool", {
            extraArgs: ["--dangerously-skip-permissions", "--dir", home],
            group: target !== "pid",
          })
          yield* awaitWithTimeout(llm.wait(1), "LLM never received the run request", "10 seconds")
          const running = yield* pollWithTimeout(
            Effect.sync(() => {
              const tool = readToolPart(dbFile, "running")
              if (!tool) return undefined
              const states = queryTestDb(dbFile, "SELECT status FROM session_run_state WHERE status = 'running'")
              if (states.length === 0) return undefined
              if (!existsSync(shellPidFile) || !existsSync(sleepPidFile) || !existsSync(lockFile)) return undefined
              const shellPid = Number(readFileSync(shellPidFile, "utf8"))
              const sleepPid = Number(readFileSync(sleepPidFile, "utf8"))
              if (!shellPid || !sleepPid) return undefined
              return { shellPid, sleepPid }
            }),
            "bash tool never reached running state with live pids, database lock, and a run state row",
            "20 seconds",
          )
          expect(isAlive(running.shellPid)).toBe(true)
          expect(isAlive(running.sleepPid)).toBe(true)

          const interruptedAt = Date.now()
          if (target === "timeout") {
            // GNU timeout sends the signal to the pid first, then to its whole
            // process group. The group copy arrives while cleanup is in flight.
            run.interrupt(signal, "pid")
            yield* pollWithTimeout(
              Effect.sync(() =>
                !isAlive(running.shellPid) && !isAlive(running.sleepPid) ? true : undefined,
              ),
              "bash tool children did not die after the first signal",
              "5 seconds",
            )
            run.interrupt(signal, "group")
          } else {
            run.interrupt(signal, target)
          }
          const result = yield* run.result

          expect(Date.now() - interruptedAt).toBeLessThan(5_000)
          expect(result.exitCode).toBe(expectedCode)
          expect(isAlive(running.shellPid)).toBe(false)
          expect(isAlive(running.sleepPid)).toBe(false)
          const part = yield* pollWithTimeout(
            Effect.sync(() => readToolPart(dbFile, "error")),
            "bash tool part was not marked error after the signal",
            "5 seconds",
          )
          expect(part.state?.error).toBe("Tool execution aborted")
          expect(part.state?.metadata?.interrupted).toBe(true)
          const runningRows = queryTestDb(dbFile, "SELECT status FROM session_run_state WHERE status = 'running'")
          expect(runningRows).toHaveLength(0)
          const runRows = queryTestDb(dbFile, "SELECT status FROM session_run_state")
          expect(runRows.filter((row) => row.status !== "idle")).toHaveLength(0)
          const supervisor = queryTestDb(
            dbFile,
            "SELECT status, last_outcome, time_completed FROM supervisor_registry WHERE supervisor_id = 'main'",
          )
          expect(supervisor).toHaveLength(1)
          expect(supervisor[0]).toMatchObject({ status: "idle", last_outcome: "cancelled" })
          expect(typeof supervisor[0]?.time_completed).toBe("number")
        }),
      30_000,
    )
  }

  cliIt.live(
    "SIGINT during a legacy transaction busy wait exits within the cleanup limit and kills the tool group",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const shellPidFile = path.join(home, "locked-shell.pid")
        const holderPidFile = path.join(home, "locked-holder.pid")
        const lockFile = path.join(home, "locked-db.ready")
        const readyFile = path.join(home, "locked-tool.ready")
        const dbFile = path.join(home, "hordecode-test.db")

        yield* llm.push(reply().text("seed ready"))
        const seed = yield* opencode.run("seed a session", {
          extraArgs: ["--dangerously-skip-permissions", "--dir", home],
        })
        expect(seed.exitCode).toBe(0)

        const seedDb = new Database(dbFile)
        const message = seedDb
          .query("SELECT id, session_id, data FROM message LIMIT 1")
          .get() as { id: string; session_id: string; data: string } | null
        expect(message).toBeTruthy()
        const insert = seedDb.prepare(
          "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)",
        )
        seedDb.transaction(() => {
          for (let i = 0; i < 250_000; i++) {
            insert.run(
              `seed_${String(i).padStart(6, "0")}`,
              message!.id,
              message!.session_id,
              i,
              i,
              JSON.stringify({ type: "text", text: `backfill bulk row ${i}` }),
            )
          }
        })()
        seedDb.close()

        // The holder locks only after the running tool and turn are saved. On a loaded machine it was faster than that
        // write, which then waited 40 s for the lock, and the test gave up before the interrupt.
        yield* llm.push(
          reply().text("running a tool while the database is locked").tool("bash", {
            command: `printf '%s' $$ > '${shellPidFile}'; bun -e 'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1]); const saved = db.query("SELECT (SELECT count(*) FROM part WHERE json_extract(data, \\"$.state.status\\") = \\"running\\") * (SELECT count(*) FROM session_run_state WHERE status = \\"running\\") AS n"); while (!saved.get().n) await Bun.sleep(20); db.exec("PRAGMA busy_timeout = 5000"); db.exec("BEGIN IMMEDIATE"); await Bun.write(process.argv[2], "locked"); await Bun.sleep(40000); db.exec("COMMIT"); db.close()' '${dbFile}' '${lockFile}' >/dev/null 2>&1 & echo $! > '${holderPidFile}'; while [ ! -f '${lockFile}' ]; do sleep 0.02; done; printf '%s' ready > '${readyFile}'; sleep 50; wait`,
            description: "Hold a database write lock while the backfill runner exercises legacy transaction busy waits",
          }),
        )
        const run = yield* opencode.startRun("run a locked tool", {
          extraArgs: ["--dangerously-skip-permissions", "--dir", home],
        })
        yield* awaitWithTimeout(llm.wait(1), "LLM never received the run request", "10 seconds")
        const running = yield* pollWithTimeout(
          Effect.sync(() => {
            const tool = readToolPart(dbFile, "running")
            if (!tool) return undefined
            const states = queryTestDb(dbFile, "SELECT status FROM session_run_state WHERE status = 'running'")
            if (states.length === 0) return undefined
            if (!existsSync(shellPidFile) || !existsSync(holderPidFile) || !existsSync(readyFile)) return undefined
            const shellPid = Number(readFileSync(shellPidFile, "utf8"))
            const holderPid = Number(readFileSync(holderPidFile, "utf8"))
            if (!shellPid || !holderPid) return undefined
            return { shellPid, holderPid }
          }),
          "bash tool never started while a database writer held the lock",
          "35 seconds",
        )
        expect(isAlive(running.shellPid)).toBe(true)
        expect(isAlive(running.holderPid)).toBe(true)
        // Let the seeded backfill enter a legacy transaction busy wait while
        // the holder keeps the write lock.
        yield* Effect.sleep(500)

        const interruptedAt = Date.now()
        run.interrupt("SIGINT", "pid")
        const result = yield* run.result

        // run.ts gives the cleanup 2 s and then exits; the rest is process start and end on a loaded machine (1.5-1.8 s idle).
        // Without the limit the exit waits for the 40 s lock.
        expect(Date.now() - interruptedAt).toBeLessThan(5_000)
        expect(result.exitCode).toBe(130)
        expect(isAlive(running.shellPid)).toBe(false)
        expect(isAlive(running.holderPid)).toBe(false)
        const part = yield* pollWithTimeout(
          Effect.sync(() => readToolPart(dbFile, "error")),
          "bash tool part was not marked error after the signal",
          "5 seconds",
        )
        expect(part.state?.error).toBe("Tool execution aborted")
        expect(part.state?.metadata?.interrupted).toBe(true)
        const runningRows = queryTestDb(dbFile, "SELECT status FROM session_run_state WHERE status = 'running'")
        expect(runningRows).toHaveLength(0)
        const supervisor = queryTestDb(
          dbFile,
          "SELECT status, last_outcome, time_completed FROM supervisor_registry WHERE supervisor_id = 'main' ORDER BY time_completed DESC LIMIT 1",
        )
        expect(supervisor).toHaveLength(1)
        expect(supervisor[0]).toMatchObject({ status: "idle", last_outcome: "cancelled" })
        expect(typeof supervisor[0]?.time_completed).toBe("number")
      }),
    60_000,
  )
})

function queryTestDb(dbFile: string, sql: string): Array<Record<string, unknown>> {
  if (!existsSync(dbFile)) return []
  try {
    const db = new Database(dbFile, { readonly: true })
    try {
      return db.query(sql).all() as Array<Record<string, unknown>>
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

type ToolPartData = {
  type?: unknown
  state?: { status?: unknown; error?: unknown; metadata?: Record<string, unknown> }
}

function readToolPart(dbFile: string, status: string): ToolPartData | undefined {
  return queryTestDb(dbFile, "SELECT data FROM part")
    .map((row) => JSON.parse(String(row.data)) as ToolPartData)
    .find((part) => part.type === "tool" && part.state?.status === status)
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
