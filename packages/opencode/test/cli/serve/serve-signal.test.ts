// Serve shutdown integration tests.
// measured the base server exiting in ~80 ms while its detached bash child stayed
// alive and the database kept the run state running.
import { describe, expect } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { awaitWithTimeout, pollWithTimeout } from "../../lib/effect"
import { reply } from "../../lib/llm-server"
import { cliIt } from "../../lib/cli-process"

describe("hordecode serve shutdown (subprocess)", () => {
  for (const [signal, expectedCode] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    cliIt.live(
      `${signal} stops the bash tool child and settles the attached run`,
      ({ home, llm, opencode }) =>
        Effect.gen(function* () {
          const shellPidFile = path.join(home, `serve-shell-${signal}.pid`)
          const sleepPidFile = path.join(home, `serve-sleep-${signal}.pid`)
          const dbFile = path.join(home, "hordecode-test.db")
          const cleanup = () => {
            for (const file of [shellPidFile, sleepPidFile]) {
              if (!existsSync(file)) continue
              const pid = Number(readFileSync(file, "utf8"))
              if (!pid) continue
              try {
                process.kill(pid, "SIGKILL")
              } catch {}
            }
          }
          return yield* Effect.gen(function* () {
            yield* llm.push(
              reply().text("running a slow tool").tool("bash", {
                command: `printf '%s' $$ > '${shellPidFile}'; sleep 30 & echo $! > '${sleepPidFile}'; wait`,
                description: "Run a slow tool while the server is signalled",
              }),
            )
            const server = yield* opencode.serve()
            yield* opencode.startRun("run a slow tool", {
              extraArgs: ["--attach", server.url, "--dangerously-skip-permissions"],
            })
            yield* awaitWithTimeout(llm.wait(1), "LLM never received the attached run", "10 seconds")
            const running = yield* pollWithTimeout(
              Effect.sync(() => {
                const tool = readToolPart(dbFile, "running")
                if (!tool) return undefined
                const states = queryTestDb(dbFile, "SELECT status FROM session_run_state WHERE status = 'running'")
                if (states.length === 0) return undefined
                if (!existsSync(shellPidFile) || !existsSync(sleepPidFile)) return undefined
                const shellPid = Number(readFileSync(shellPidFile, "utf8"))
                const sleepPid = Number(readFileSync(sleepPidFile, "utf8"))
                if (!shellPid || !sleepPid) return undefined
                return { shellPid, sleepPid }
              }),
              "bash tool never reached running state with live pids and a run state row",
              "20 seconds",
            )
            expect(isAlive(running.shellPid)).toBe(true)
            expect(isAlive(running.sleepPid)).toBe(true)

            const interruptedAt = Date.now()
            server.signal(signal)
            const exitCode = yield* awaitWithTimeout(
              Effect.promise(() => server.exited),
              "serve did not exit after the signal",
              "15 seconds",
            )

            expect(exitCode).toBe(expectedCode)
            expect(Date.now() - interruptedAt).toBeLessThan(5_000)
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
          }).pipe(Effect.ensuring(Effect.sync(cleanup)))
        }),
      60_000,
    )
  }

  cliIt.live(
    "SIGTERM settles only sessions owned by the exiting serve process",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const ownShellFile = path.join(home, "own-shell.pid")
        const ownSleepFile = path.join(home, "own-sleep.pid")
        const foreignShellFile = path.join(home, "foreign-shell.pid")
        const foreignSleepFile = path.join(home, "foreign-sleep.pid")
        const dbFile = path.join(home, "hordecode-test.db")
        const cleanup = () => {
          for (const file of [ownShellFile, ownSleepFile, foreignShellFile, foreignSleepFile]) {
            if (!existsSync(file)) continue
            const pid = Number(readFileSync(file, "utf8"))
            if (!pid) continue
            try {
              process.kill(pid, "SIGKILL")
            } catch {}
          }
        }
        return yield* Effect.gen(function* () {
          yield* llm.push(
            reply().text("running the own slow tool").tool("bash", {
              command: `printf '%s' $$ > '${ownShellFile}'; sleep 30 & echo $! > '${ownSleepFile}'; wait`,
              description: "Own slow tool",
            }),
          )
          yield* llm.push(
            reply().text("running the foreign slow tool").tool("bash", {
              command: `printf '%s' $$ > '${foreignShellFile}'; sleep 30 & echo $! > '${foreignSleepFile}'; wait`,
              description: "Foreign slow tool",
            }),
          )
          const server = yield* opencode.serve()
          yield* opencode.startRun("run a slow tool", {
            extraArgs: ["--attach", server.url, "--dangerously-skip-permissions"],
          })
          yield* awaitWithTimeout(llm.wait(1), "LLM never received the first attached run", "10 seconds")
          const own = yield* pollWithTimeout(
            Effect.sync(() => {
              const rows = queryTestDb(
                dbFile,
                "SELECT session_id, status, owner FROM session_run_state WHERE status = 'running' AND agent_id = 'main'",
              )
              if (rows.length !== 1) return undefined
              if (!existsSync(ownShellFile) || !existsSync(ownSleepFile)) return undefined
              const shellPid = Number(readFileSync(ownShellFile, "utf8"))
              const sleepPid = Number(readFileSync(ownSleepFile, "utf8"))
              if (!shellPid || !sleepPid) return undefined
              return {
                sessionID: String(rows[0]!.session_id),
                owner: String(rows[0]!.owner),
                shellPid,
                sleepPid,
              }
            }),
            "first run never reached running state with live pids",
            "20 seconds",
          )
          expect(own.owner.length).toBeGreaterThan(0)
          expect(isAlive(own.shellPid)).toBe(true)
          expect(isAlive(own.sleepPid)).toBe(true)

          const other = yield* opencode.serve()
          yield* opencode.startRun("run a slow tool", {
            extraArgs: ["--attach", other.url, "--dangerously-skip-permissions"],
          })
          yield* awaitWithTimeout(llm.wait(2), "LLM never received the second attached run", "10 seconds")
          const foreign = yield* pollWithTimeout(
            Effect.sync(() => {
              const rows = queryTestDb(
                dbFile,
                "SELECT session_id, status, owner FROM session_run_state WHERE status = 'running' AND agent_id = 'main'",
              )
              if (rows.length !== 2) return undefined
              const row = rows.find((item) => String(item.session_id) !== own.sessionID)
              if (!row || String(row.owner) === own.owner) return undefined
              if (!existsSync(foreignShellFile) || !existsSync(foreignSleepFile)) return undefined
              const shellPid = Number(readFileSync(foreignShellFile, "utf8"))
              const sleepPid = Number(readFileSync(foreignSleepFile, "utf8"))
              if (!shellPid || !sleepPid) return undefined
              return {
                sessionID: String(row.session_id),
                owner: String(row.owner),
                shellPid,
                sleepPid,
              }
            }),
            "second run never reached running state with its own owner and live pids",
            "20 seconds",
          )
          expect(readToolPartForSession(dbFile, own.sessionID, "running")).toBeDefined()
          expect(readToolPartForSession(dbFile, foreign.sessionID, "running")).toBeDefined()
          const foreignSupervisorBefore = queryTestDb(
            dbFile,
            `SELECT status, last_outcome, time_completed FROM supervisor_registry WHERE session_id = '${foreign.sessionID}' AND supervisor_id = 'main'`,
          )
          expect(foreignSupervisorBefore).toHaveLength(1)

          const interruptedAt = Date.now()
          server.signal("SIGTERM")
          const exitCode = yield* awaitWithTimeout(
            Effect.promise(() => server.exited),
            "serve did not exit after SIGTERM",
            "15 seconds",
          )
          expect(exitCode).toBe(143)
          expect(Date.now() - interruptedAt).toBeLessThan(5_000)

          expect(isAlive(own.shellPid)).toBe(false)
          expect(isAlive(own.sleepPid)).toBe(false)
          const ownPart = yield* pollWithTimeout(
            Effect.sync(() => readToolPartForSession(dbFile, own.sessionID, "error")),
            "own tool part was not marked error",
            "5 seconds",
          )
          expect(ownPart.state?.error).toBe("Tool execution aborted")
          expect(ownPart.state?.metadata?.interrupted).toBe(true)
          const ownRun = queryTestDb(
            dbFile,
            `SELECT status FROM session_run_state WHERE session_id = '${own.sessionID}' AND agent_id = 'main'`,
          )
          expect(ownRun.filter((row) => row.status === "running")).toHaveLength(0)
          expect(ownRun.every((row) => row.status === "idle")).toBe(true)
          const ownSupervisor = queryTestDb(
            dbFile,
            `SELECT status, last_outcome, time_completed FROM supervisor_registry WHERE session_id = '${own.sessionID}' AND supervisor_id = 'main'`,
          )
          expect(ownSupervisor[0]).toMatchObject({ status: "idle", last_outcome: "cancelled" })
          expect(typeof ownSupervisor[0]?.time_completed).toBe("number")

          expect(isAlive(foreign.shellPid)).toBe(true)
          expect(isAlive(foreign.sleepPid)).toBe(true)
          const foreignRun = queryTestDb(
            dbFile,
            `SELECT status, owner FROM session_run_state WHERE session_id = '${foreign.sessionID}' AND agent_id = 'main'`,
          )
          expect(foreignRun).toHaveLength(1)
          expect(foreignRun[0]).toMatchObject({ status: "running", owner: foreign.owner })
          expect(readToolPartForSession(dbFile, foreign.sessionID, "running")).toBeDefined()
          expect(readToolPartForSession(dbFile, foreign.sessionID, "error")).toBeUndefined()
          const foreignSupervisorAfter = queryTestDb(
            dbFile,
            `SELECT status, last_outcome, time_completed FROM supervisor_registry WHERE session_id = '${foreign.sessionID}' AND supervisor_id = 'main'`,
          )
          expect(foreignSupervisorAfter).toEqual(foreignSupervisorBefore)
        }).pipe(Effect.ensuring(Effect.sync(cleanup)))
      }),
    90_000,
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

function readToolPartForSession(dbFile: string, sessionID: string, status: string): ToolPartData | undefined {
  return queryTestDb(dbFile, `SELECT data FROM part WHERE session_id = '${sessionID}'`)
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
