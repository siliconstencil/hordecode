// regression test: `hordecode export` must tolerate a partial session ID
// (a prefix of the full ses_<rest> string) by falling back to a bounded
// listGlobal scan when the exact get() lookup fails. Exact full IDs continue
// to resolve without a list scan; zero or ambiguous prefix matches surface
// the typed NotFoundError so the CLI can render "Session not found".
import { describe, expect, it } from "bun:test"
import { Cause, Effect, Exit } from "effect"
import { NotFoundError } from "../../../src/storage/storage"
import { SessionID } from "../../../src/session/schema"
import { resolveSessionByPrefix } from "../../../src/cli/cmd/export"

// In-memory Session.Interface stub. Real `Session.Service` lives in
// packages/opencode/src/session/session.ts and would need a database +
// instance lifecycle, far more than a unit test for prefix resolution should
// pull in. The helper only ever touches `get` and `listGlobal`.
function makeStub(opts: {
  exact?: { id: string; title?: string; directory?: string; parentID?: string }
  listed?: Array<{ id: string; title?: string; directory?: string; parentID?: string }>
}) {
  const calls = { get: 0, listGlobal: 0 }
  const listed = (opts.listed ?? []).map((s) => ({
    id: SessionID.make(s.id),
    title: s.title ?? "",
    directory: s.directory ?? "/work/A",
    parentID: s.parentID ? SessionID.make(s.parentID) : undefined,
  }))
  // The helper only ever touches `get` and `listGlobal`. Cast the stub to the
  // helper's expected Service shape so generic inference flows through and
  // `result.id` is typed as a real string in the assertions below.
  const svc = {
    get: (id: SessionID) => {
      calls.get += 1
      if (opts.exact && opts.exact.id === id) {
        return Effect.succeed({
          id,
          title: opts.exact.title ?? "exact",
          directory: opts.exact.directory ?? "/work/A",
          parentID: opts.exact.parentID ? SessionID.make(opts.exact.parentID) : undefined,
        })
      }
      const row = listed.find((s) => s.id === id)
      if (row) return Effect.succeed(row)
      return Effect.fail(new NotFoundError({ message: `not found: ${id}` }))
    },
    listGlobal: (input?: { directory?: string; limit?: number }) => {
      calls.listGlobal += 1
      const rows = input?.directory ? listed.filter((s) => s.directory === input.directory) : listed
      return Effect.succeed(rows.slice(0, input?.limit ?? 200))
    },
  } as unknown as Parameters<typeof resolveSessionByPrefix>[0]
  return { calls, svc }
}

describe("resolveSessionByPrefix", () => {
  it("returns the full session info on an exact ID match without falling back to listGlobal", async () => {
    const stub = makeStub({ exact: { id: "ses_abc123" } })
    const result = await Effect.runPromise(resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc123"), "/work/A"))
    expect((result as { id: string }).id).toBe("ses_abc123")
    expect(stub.calls.get).toBe(1)
    expect(stub.calls.listGlobal).toBe(0)
  })

  it("falls back to a listGlobal prefix scan and returns the unique match", async () => {
    // Single match in the list: "ses_abc" prefix matches only "ses_abc123".
    const stub = makeStub({ listed: [{ id: "ses_abc123" }, { id: "ses_def456" }] })
    const result = await Effect.runPromise(resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc"), "/work/A"))
    expect((result as { id: string }).id).toBe("ses_abc123")
    expect(stub.calls.get).toBe(1)
    expect(stub.calls.listGlobal).toBe(1)
  })

  it("finds an in-directory session older than 200 newer sessions in other directories", async () => {
    // The global page is ordered newest-first: 250 sessions in /work/B bury the
    // one /work/A session. A directory-scoped query must still return it.
    const foreign = Array.from({ length: 250 }, (_, i) => ({
      id: `ses_b${String(i).padStart(4, "0")}`,
      directory: "/work/B",
    }))
    const stub = makeStub({ listed: [...foreign, { id: "ses_abc123", directory: "/work/A" }] })
    const result = await Effect.runPromise(resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc"), "/work/A"))
    expect((result as { id: string }).id).toBe("ses_abc123")
  })

  it("resolves a child whose root ancestor is in this directory", async () => {
    // The child row carries its own cwd. Only the ancestor walk admits it, so a
    // directory-scoped first query alone cannot replace the scoped filter.
    const stub = makeStub({
      listed: [
        { id: "ses_abc999", directory: "/work/B", parentID: "ses_root" },
        { id: "ses_root", directory: "/work/A" },
      ],
    })
    const result = await Effect.runPromise(resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc"), "/work/A"))
    expect((result as { id: string }).id).toBe("ses_abc999")
  })

  it("fails with NotFoundError when the prefix matches multiple sessions (ambiguous)", async () => {
    // 2 matches: ambiguous prefix; helper must surface NotFoundError instead of guessing.
    const stub = makeStub({ listed: [{ id: "ses_abc111" }, { id: "ses_abc222" }] })
    const exit = await Effect.runPromiseExit(resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc"), "/work/A"))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const failure = Cause.squash(exit.cause) as unknown as { _tag?: string; message?: string }
      expect(failure._tag).toBe("NotFoundError")
      expect(failure.message).toContain("ses_abc")
    }
  })

  it("fails with NotFoundError for an exact id in another directory", async () => {
    const stub = makeStub({ exact: { id: "ses_foreign", directory: "/work/B" } })
    const exit = await Effect.runPromiseExit(resolveSessionByPrefix(stub.svc, SessionID.make("ses_foreign"), "/work/A"))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(stub.calls.listGlobal).toBe(0)
  })

  it("ignores a foreign prefix match and picks the match in this directory", async () => {
    const stub = makeStub({
      listed: [
        { id: "ses_abc111", directory: "/work/B" },
        { id: "ses_abc222", directory: "/work/A" },
      ],
    })
    const result = await Effect.runPromise(
      resolveSessionByPrefix(stub.svc, SessionID.make("ses_abc"), "/work/A"),
    )
    expect((result as { id: string }).id).toBe("ses_abc222")
  })

  it("fails with NotFoundError when the prefix matches nothing", async () => {
    const stub = makeStub({ listed: [{ id: "ses_xyz789" }] })
    const exit = await Effect.runPromiseExit(resolveSessionByPrefix(stub.svc, SessionID.make("ses_zzz"), "/work/A"))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const failure = Cause.squash(exit.cause) as unknown as { _tag?: string; message?: string }
      expect(failure._tag).toBe("NotFoundError")
      expect(failure.message).toContain("ses_zzz")
    }
  })
})
