import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { View } from "../../src/feature-plugins/sidebar/go-usage"
import { loadGoUsage, resetGoUsage } from "../../src/component/go-usage"

let testSetup: Awaited<ReturnType<typeof testRender>> | undefined
beforeEach(() => resetGoUsage())
afterEach(() => {
  testSetup?.renderer.destroy()
  testSetup = undefined
})

const color = RGBA.fromInts(200, 200, 200)
const api = (answer: { data?: unknown; error?: unknown }) =>
  ({
    theme: { current: { text: color, textMuted: color, error: color, warning: color } },
    client: { usage: { go: async () => answer } },
  }) as unknown as TuiPluginApi

const meters = {
  rolling: { percent: 12, limited: false, resetsAt: 1 },
  weekly: { percent: 75, limited: false, resetsAt: 2 },
  monthly: { percent: 100, limited: true, resetsAt: 3 },
}

async function frame(answer: { data?: unknown; error?: unknown }) {
  testSetup = await testRender(() => <View api={api(answer)} />, { width: 40, height: 8 })
  await testSetup.renderOnce()
  await Bun.sleep(10)
  await testSetup.renderOnce()
  return testSetup.captureCharFrame()
}

describe("sidebar go usage", () => {
  test("shows the three windows with percent and a limit marker", async () => {
    const out = await frame({ data: meters })
    expect(out).toContain("Go usage")
    expect(out).toContain("5 hour")
    expect(out).toContain("12%")
    expect(out).toContain("75%")
    expect(out).toContain("limit")
  })

  test("keeps the last meters and shows their age when a refresh fails", async () => {
    await loadGoUsage({ usage: { go: async () => ({ data: meters }) } })
    const error = { data: { message: "This key is not a Go subscription key" } }
    await loadGoUsage({ usage: { go: async () => ({ error }) } }, { force: true })
    const out = await frame({ error })
    expect(out).toContain("Go usage")
    expect(out).toContain("12%")
    expect(out).toContain("stale")
  })

  test("shows nothing without a key or when the route fails", async () => {
    expect(await frame({ data: null })).not.toContain("Go usage")
    testSetup?.renderer.destroy()
    resetGoUsage()
    expect(await frame({ error: { _tag: "UpstreamError" } })).not.toContain("Go usage")
  })

  // G5: the meters are the Go account's; a session on another provider is named under the title.
  test("names the session provider when it is not opencode-go", async () => {
    const withSession = (providerID: string) =>
      ({
        ...(api({ data: meters }) as object),
        state: { session: { messages: () => [{ role: "assistant", providerID }] } },
      }) as unknown as TuiPluginApi
    testSetup = await testRender(() => <View api={withSession("commandcode")} session_id="s1" />, { width: 40, height: 8 })
    await testSetup.renderOnce()
    await Bun.sleep(10)
    await testSetup.renderOnce()
    expect(testSetup.captureCharFrame()).toContain("session on commandcode")
    testSetup.renderer.destroy()
    resetGoUsage()
    testSetup = await testRender(() => <View api={withSession("opencode-go")} session_id="s1" />, { width: 40, height: 8 })
    await testSetup.renderOnce()
    await Bun.sleep(10)
    await testSetup.renderOnce()
    const out = testSetup.captureCharFrame()
    expect(out).toContain("Go usage")
    expect(out).not.toContain("session on")
  })
})
