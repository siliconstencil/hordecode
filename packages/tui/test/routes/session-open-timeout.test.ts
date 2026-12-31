import { afterEach, expect, jest, test } from "bun:test"
import { openSession, SESSION_OPEN_TIMEOUT_MS, type SessionOpenDeps } from "../../src/routes/session/index"

afterEach(() => {
  jest.useRealTimers()
})

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function deps(overrides: Partial<SessionOpenDeps> = {}): SessionOpenDeps {
  return {
    sessionID: "ses_hang",
    signal: new AbortController().signal,
    previousWorkspace: undefined,
    getSession: async () => ({ data: { workspaceID: undefined, directory: "/tmp/test" } }),
    setWorkspace: () => {},
    bootstrap: async () => {},
    reconnectEditor: () => {},
    syncSession: async () => {},
    onLoaded: () => {},
    onMissing: () => {},
    onError: () => {},
    getSupervisors: async () => [],
    onUnrenderable: () => {},
    ...overrides,
  }
}

test("refuses a writer host child session before workspace bootstrap or sync", async () => {
  const events: string[] = []
  const refusals: string[] = []
  await openSession(
    deps({
      sessionID: "ses_writer",
      getSession: async () => ({ data: { id: "ses_writer", parentID: "ses_parent", directory: "/tmp/test" } }),
      getSupervisors: async () => [{ mode: "subagent", agent: "checkpoint-writer" }],
      bootstrap: async () => {
        events.push("bootstrap")
        return
      },
      syncSession: async () => {
        events.push("sync")
        return
      },
      onLoaded: () => {
        events.push("loaded")
      },
      onUnrenderable: (reason) => refusals.push(reason),
    }),
  )
  expect(refusals).toHaveLength(1)
  expect(refusals[0]).toContain("runtime-spawned checkpoint-writer")
  expect(events).toEqual([])
})

test("opens a peer child session", async () => {
  const events: string[] = []
  await openSession(
    deps({
      sessionID: "ses_peer",
      getSession: async () => ({ data: { id: "ses_peer", parentID: "ses_parent", directory: "/tmp/test" } }),
      getSupervisors: async () => [{ mode: "peer", agent: "general" }],
      onUnrenderable: (reason) => events.push(`refused:${reason}`),
      onLoaded: () => events.push("loaded"),
    }),
  )
  expect(events).toEqual(["loaded"])
})

test("opens a root session without fetching supervisor rows", async () => {
  let fetched = false
  let loaded = false
  await openSession(
    deps({
      sessionID: "ses_root",
      getSession: async () => ({ data: { id: "ses_root", directory: "/tmp/test" } }),
      getSupervisors: async () => {
        fetched = true
        return []
      },
      onLoaded: () => {
        loaded = true
      },
    }),
  )
  expect(fetched).toBe(false)
  expect(loaded).toBe(true)
})

test("refuses a child session when supervisor rows stay unreadable", async () => {
  const refusals: string[] = []
  await openSession(
    deps({
      sessionID: "ses_child",
      getSession: async () => ({ data: { id: "ses_child", parentID: "ses_parent", directory: "/tmp/test" } }),
      getSupervisors: async () => {
        throw new Error("supervisor route offline")
      },
      onUnrenderable: (reason) => refusals.push(reason),
    }),
  )
  expect(refusals).toHaveLength(1)
  expect(refusals[0]).toContain("could not verify whether ses_child is a conversation")
})

test("session.get hang reports a timed-out load after 10s", async () => {
  jest.useFakeTimers()
  const errors: unknown[] = []
  const hanging = new Promise<never>(() => {})
  const task = openSession(deps({ getSession: () => hanging, onError: (error) => errors.push(error) }))

  await flush()
  jest.advanceTimersByTime(SESSION_OPEN_TIMEOUT_MS - 1)
  await flush()
  expect(errors).toHaveLength(0)

  jest.advanceTimersByTime(1)
  await flush()
  expect(errors).toHaveLength(1)
  expect((errors[0] as Error).message).toBe("Session ses_hang failed to load: timed out after 10s")
  await task
})

test("sync.session.sync hang reports a timed-out load after 10s", async () => {
  jest.useFakeTimers()
  const errors: unknown[] = []
  const hanging = new Promise<never>(() => {})
  const task = openSession(deps({ syncSession: () => hanging, onError: (error) => errors.push(error) }))

  await flush()
  jest.advanceTimersByTime(SESSION_OPEN_TIMEOUT_MS - 1)
  await flush()
  expect(errors).toHaveLength(0)

  jest.advanceTimersByTime(1)
  await flush()
  expect(errors).toHaveLength(1)
  expect((errors[0] as Error).message).toBe("Session ses_hang failed to load: timed out after 10s")
  await task
})

test("aborted session open neither reports nor loads after the request resolves", async () => {
  const ctrl = new AbortController()
  let resolveSession!: (value: { data: { workspaceID: undefined; directory: string } }) => void
  const getSession = (signal: AbortSignal) => {
    expect(signal).toBe(ctrl.signal)
    return new Promise<{ data: { workspaceID: undefined; directory: string } }>((resolve) => {
      resolveSession = resolve
    })
  }
  const events: string[] = []
  const task = openSession(
    deps({
      signal: ctrl.signal,
      getSession,
      onLoaded: () => events.push("loaded"),
      onMissing: () => events.push("missing"),
      onError: () => events.push("error"),
    }),
  )

  ctrl.abort()
  resolveSession({ data: { workspaceID: undefined, directory: "/tmp/test" } })
  await task
  expect(events).toEqual([])
})

test("one failed load is tried again; a lasting failure is reported once", async () => {
  const seen: string[] = []
  let calls = 0
  const run = (failures: number) => {
    calls = 0
    return openSession(
      deps({
        syncSession: async () => {
          if (++calls <= failures) throw new Error("database is locked")
        },
        onLoaded: () => seen.push("loaded"),
        onError: (error) => seen.push((error as Error).message),
      }),
    )
  }
  await run(1)
  expect(seen).toEqual(["loaded"])
  await run(9)
  expect(seen).toEqual(["loaded", "database is locked"])
  expect(calls).toBe(3)
})
