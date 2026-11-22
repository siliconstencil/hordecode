import { afterEach, describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { View } from "../../src/feature-plugins/sidebar/telemetry"

let testSetup: Awaited<ReturnType<typeof testRender>> | undefined
afterEach(() => {
  testSetup?.renderer.destroy()
  testSetup = undefined
})

function mockApi(counts: { turns: number; steps: number; createdAt: number | null }): TuiPluginApi {
  const color = RGBA.fromInts(200, 200, 200)
  return {
    theme: { current: { text: color, textMuted: color, error: color, warning: color } },
    state: {
      session: {
        messages: () => [],
        get: () => undefined,
        children: () => [],
        counts: () => counts,
        count: () => 0,
        diff: () => [],
        todo: () => [],
        todoUpdatedAt: () => undefined,
        status: () => undefined,
        permission: () => [],
        question: () => [],
        goal: () => undefined,
        task: () => [],
        instructions: () => undefined,
      },
      provider: [],
      part: () => [],
      config: {},
      instructions: () => [],
      lsp: () => [],
      mcp: () => [],
      cron: () => [],
      supervisor: () => [],
    },
    kv: { get: (_key: string, fallback: unknown) => fallback, set: () => {}, ready: true },
    client: undefined as never,
    event: undefined as never,
    keymap: undefined as never,
    ui: { dialog: { clear() {}, replace() {}, setSize() {}, size: "medium" as const, depth: 0, open: false } },
    attention: { notify: async () => ({ ok: false, notification: false, sound: false }) },
    tuiConfig: {} as never,
  } as unknown as TuiPluginApi
}

describe("telemetry counter render", () => {
  test("header shows the server counts in the combined default", async () => {
    testSetup = await testRender(() => <View api={mockApi({ turns: 4, steps: 11, createdAt: 1 })} session_id="ses_t" />, {
      width: 60,
      height: 12,
    })
    await testSetup.renderOnce()
    expect(testSetup.captureCharFrame()).toContain("4 turns · 11 steps")
  })
})
