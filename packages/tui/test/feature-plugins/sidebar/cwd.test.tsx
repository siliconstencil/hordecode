/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender, type JSX } from "@opentui/solid"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { Global } from "@opencode-ai/core/global"
import plugin from "../../../src/feature-plugins/sidebar/cwd"

let testSetup: Awaited<ReturnType<typeof testRender>> | undefined

afterEach(() => {
  testSetup?.renderer.destroy()
  testSetup = undefined
})

function mountCwd(input: { directory: string; instanceDirectory: string; branch?: string; remoteBranch?: string }) {
  let slot: ((ctx: unknown, props: { session_id: string }) => JSX.Element) | undefined
  let vcsCalls = 0
  const color = RGBA.fromInts(200, 200, 200)
  const api = {
    theme: { current: new Proxy({}, { get: () => color }) },
    state: {
      path: { directory: input.instanceDirectory },
      vcs: input.branch ? { branch: input.branch } : undefined,
      session: {
        get: () => ({ id: "ses_1", directory: input.directory }),
      },
    },
    client: {
      vcs: {
        get: async () => {
          vcsCalls += 1
          return { data: input.remoteBranch ? { branch: input.remoteBranch } : undefined }
        },
      },
    },
    slots: {
      register(options: { slots: { sidebar_content: (ctx: unknown, props: { session_id: string }) => JSX.Element } }) {
        slot = options.slots.sidebar_content
      },
    },
  } as unknown as TuiPluginApi

  return {
    api,
    render: async () => {
      await (plugin.tui as (api: TuiPluginApi) => Promise<void>)(api)
      expect(slot).toBeDefined()
      testSetup = await testRender(() => slot!(undefined, { session_id: "ses_1" }), { width: 60, height: 10 })
      let frame = ""
      const start = Date.now()
      while (Date.now() - start < 2000) {
        await testSetup.renderOnce()
        frame = testSetup.captureCharFrame()
        if (frame.includes("Directory") && frame.includes("~")) return frame
        await Bun.sleep(10)
      }
      return frame
    },
    vcsCalls: () => vcsCalls,
  }
}

test("shows the instance branch for the instance directory without a vcs request", async () => {
  const project = `${Global.Path.home}/project`
  const mounted = mountCwd({
    directory: `${project}/packages/tui`,
    instanceDirectory: `${project}/packages/tui`,
    branch: "main",
    remoteBranch: "wrong",
  })
  const frame = await mounted.render()
  expect(frame).toContain("~/project/packages/tui:main")
  expect(frame).not.toContain("wrong")
  expect(mounted.vcsCalls()).toBe(0)
})

test("fetches the branch once for a foreign session directory", async () => {
  const project = `${Global.Path.home}/project`
  const mounted = mountCwd({
    directory: `${project}/build-worktrees/uxa`,
    instanceDirectory: project,
    branch: "main",
    remoteBranch: "dev/0.1.9-uxa",
  })
  const frame = await mounted.render()
  expect(frame).toContain("~/project/build-worktrees/uxa:dev/0.1.9-uxa")
  expect(frame).not.toContain(":main")
  expect(mounted.vcsCalls()).toBe(1)
})
