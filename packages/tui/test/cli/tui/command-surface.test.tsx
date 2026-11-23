import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Global } from "@opencode-ai/core/global"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory } from "../../fixture/tui-sdk"
import diffViewer from "../../../src/feature-plugins/system/diff-viewer"
import { paletteSectionRows } from "../../../src/component/command-palette"

// SF-D7: the palette inventory is read from the live keymap registry, not a
// hand-written table, so a duplicate or a command without a handler fails here.
// SF-D8: slash capture walks the same registry and keeps server-side commands
// (model prompts) in an opt-in class instead of silently treating them as client
// slashes.

const MODEL_PROMPT_COMMANDS = ["init", "review", "dream", "distill", "goal", "contract", "rebuild"] as const

type Mounted = {
  setup: Awaited<ReturnType<typeof createTestRenderer>>
  api: TuiPluginApi
  task: Promise<void>
}

let mounted: Mounted | undefined

beforeAll(async () => {
  const setup = await createTestRenderer({ width: 100, height: 30, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const calls = createFetch()
  let started!: (api: TuiPluginApi) => void
  const ready = new Promise<TuiPluginApi>((resolve) => {
    started = resolve
  })

  const { run } = await import("../../../src/app")
  const task = Effect.runPromise(
    run({
      url: "http://test",
      directory,
      config: createTuiResolvedConfig({ plugin_enabled: {} }),
      fetch: calls.fetch,
      events: events.source,
      args: { continue: true },
      pluginHost: {
        async start(input) {
          await diffViewer.tui(input.api, undefined, {
            id: "diff-viewer",
            source: "internal",
            spec: "diff-viewer",
            target: "",
            first_time: 0,
            last_time: 0,
            time_changed: 0,
            load_count: 1,
            fingerprint: "test",
            state: "first",
          })
          started(input.api)
        },
        async dispose() {},
      },
    }).pipe(Effect.provide(AppNodeBuilder.build(Global.node))),
  )

  const api = await ready
  await setup.renderOnce()
  mounted = { setup, api, task }
})

afterAll(async () => {
  if (!mounted) return
  mounted.api.keymap.dispatchCommand("app.exit")
  await mounted.task
  if (!mounted.setup.renderer.isDestroyed) mounted.setup.renderer.destroy()
  mock.restore()
})

function paletteEntries() {
  if (!mounted) throw new Error("app not mounted")
  // Same filter the palette component applies: hidden rows are not UI rows.
  return mounted.api.keymap.getCommandEntries({
    visibility: "reachable",
    namespace: "palette",
    filter: (command) => command.hidden !== true,
  })
}

describe("palette inventory", () => {
  test("suggested rows are not duplicated", () => {
    const rows = paletteSectionRows(
      [
        { value: "model.list", suggested: true, category: "Agent" },
        { value: "session.list", suggested: false, category: "Session" },
        { value: "session.new", suggested: false, category: "Session" },
      ],
      "Suggested",
    )
    expect(rows.map((row) => row.value)).toEqual(["suggested:model.list", "session.list", "session.new"])
    expect(new Set(rows.map((row) => row.value)).size).toBe(rows.length)
  })

  test("every reachable palette command is unique and has a handler", () => {
    const entries = paletteEntries()
    expect(entries.length).toBeGreaterThan(0)

    const names = entries.map((entry) => entry.command.name)
    expect(new Set(names).size).toBe(names.length)

    for (const entry of entries) {
      expect(typeof entry.command.run).toBe("function")
    }
  })

  test("the variant cycle is unreachable when the model has no variants", () => {
    const names = paletteEntries().map((entry) => entry.command.name)
    expect(names).not.toContain("variant.cycle")
    expect(names).not.toContain("variant.list")
  })

  test("no palette row is registered twice under one title", () => {
    const titles = paletteEntries()
      .map((entry) => entry.command.title)
      .filter((title): title is string => typeof title === "string")
    expect(new Set(titles).size).toBe(titles.length)
  })
})

describe("slash capture harness", () => {
  const clientRows = () => {
    const rows = paletteEntries()
      .filter((entry) => typeof entry.command.slashName === "string" && entry.command.slashName)
      .map((entry) => ({
        slash: `/${entry.command.slashName as string}`,
        command: entry.command.name,
      }))
    return rows
  }

  test("every client slash maps to a registered command", () => {
    const rows = clientRows()
    expect(rows.length).toBeGreaterThan(0)
    const registered = new Set(
      (mounted?.api.keymap.getCommands({ visibility: "reachable" }) ?? []).map((command) => command.name),
    )
    for (const row of rows) {
      expect(registered.has(row.command)).toBe(true)
    }
    expect(new Set(rows.map((row) => row.slash)).size).toBe(rows.length)
  })

  test("the registry includes /diff", () => {
    const rows = clientRows()
    expect(rows.some((row) => row.slash === "/diff")).toBe(true)
  })

  test("model-prompt commands stay in an opt-in class", () => {
    const client = new Set(clientRows().map((row) => row.slash))
    const model = MODEL_PROMPT_COMMANDS.map((name) => `/${name}`)
    for (const slash of model) {
      expect(client.has(slash)).toBe(false)
    }
    expect(model.length).toBe(MODEL_PROMPT_COMMANDS.length)
  })
})
