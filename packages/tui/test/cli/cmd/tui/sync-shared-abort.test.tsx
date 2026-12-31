/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { json, mount, wait } from "./sync-fixture"

const sessionID = "ses_shared_abort"

const session = {
  id: sessionID,
  title: "shared abort",
  time: { created: 0, updated: 0 },
  version: "1.15.13",
  directory: "/tmp/opencode/packages/opencode",
}

test("aborting one caller does not cancel another caller's shared hydration", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")

  let resolveMessages!: (response: Response) => void
  const messages = new Promise<Response>((resolve) => {
    resolveMessages = resolve
  })
  let requested = false
  const { app, sync } = await mount((url) => {
    if (url.pathname === `/session/${sessionID}`) return json(session)
    if (url.pathname === `/session/${sessionID}/message`) {
      requested = true
      return messages
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
    return undefined
  }, tmp.path)

  try {
    const first = new AbortController()
    const second = new AbortController()
    const one = sync.session.sync(sessionID, first.signal)
    await wait(() => requested)
    const two = sync.session.sync(sessionID, second.signal)

    first.abort()
    await expect(one).rejects.toThrow("session sync aborted")

    resolveMessages(json([]))
    await expect(two).resolves.toBeUndefined()
    expect(sync.session.get(sessionID)?.title).toBe("shared abort")
  } finally {
    app.renderer.destroy()
  }
})
