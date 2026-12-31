/** @jsxImportSource @opentui/solid */
/**
 * Reproducer for #26560 — TUI crashes with
 *   `TypeError: undefined is not an object (evaluating 'f.data.map')`
 * when entering a session whose messages endpoint returns a non-2xx.
 * The failure path is `sync.tsx#sync.session.sync` reading
 * `messages.data!` while the SDK leaves `data` undefined on error.
 *
 * Since 0.1.9 the failure is no longer shown as an empty session: sync rejects with the server's
 * text (openSession shows it and goes home) and the session is loaded again on the next open.
 */
import { describe, expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { errorMessage } from "../../../../src/util/error"
import { directory, json, mount } from "./sync-fixture"

const sessionID = "ses_undef"

describe("tui sync (#26560)", () => {
  test("a session whose messages cannot be loaded is reported, not shown empty, and loads on the next open", async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")

    const sessionPayload = {
      id: sessionID,
      title: "broken",
      time: { created: 0, updated: 0 },
      version: "1.14.42",
      directory,
      project_id: "proj_test",
    }
    let broken = true
    const { app, sync } = await mount((url) => {
      if (url.pathname === `/session/${sessionID}`) return json(sessionPayload)
      if (url.pathname === `/session/${sessionID}/message`)
        return broken
          ? json({ name: "UnknownError", data: { message: "archive file 2026-11.db is missing" } }, { status: 500 })
          : json([])
      if (url.pathname === `/session/${sessionID}/todo`) return json([])
      if (url.pathname === `/session/${sessionID}/diff`) return json([])
      if (url.pathname === "/session") return json([sessionPayload])
      return undefined
    }, tmp.path)

    try {
      const error = await sync.session.sync(sessionID).then(
        () => undefined,
        (error: unknown) => error,
      )
      expect(errorMessage(error)).toContain("archive file 2026-11.db is missing")
      broken = false
      await sync.session.sync(sessionID)
      expect(sync.data.message[sessionID]).toBeDefined()
    } finally {
      app.renderer.destroy()
    }
  })
})
