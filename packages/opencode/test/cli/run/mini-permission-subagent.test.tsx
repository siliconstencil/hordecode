/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { PermissionRequest } from "@opencode-ai/sdk/v2"
import { RunPermissionBody } from "@/cli/cmd/run/footer.permission"
import { RUN_THEME_FALLBACK } from "@/cli/cmd/run/theme"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { useRenderer } from "@opentui/solid"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "@opencode-ai/tui/keymap"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { onCleanup } from "solid-js"

const config = createTuiResolvedConfig()

function request(metadata: Record<string, unknown>): PermissionRequest {
  return {
    id: "perm-subagent",
    sessionID: "ses_child",
    permission: "bash_delete",
    patterns: ["rm scratch.txt"],
    metadata: { command: "rm scratch.txt", ...metadata },
    always: [],
    forced: true,
  } as PermissionRequest
}

async function render(request: PermissionRequest) {
  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const off = registerOpencodeKeymap(keymap, renderer, config)
    onCleanup(off)
    return (
      <OpencodeKeymapProvider keymap={keymap}>
        <box width={100} height={20}>
          <RunPermissionBody
            request={request}
            theme={RUN_THEME_FALLBACK.footer}
            block={RUN_THEME_FALLBACK.block}
            onReply={() => {}}
          />
        </box>
      </OpencodeKeymapProvider>
    )
  }
  const app = await testRender(() => <Harness />, { width: 100, height: 20, kittyKeyboard: true })
  await app.renderOnce()
  return app
}

test("the mini permission footer shows the subagent that raised the ask", async () => {
  const app = await render(request({ subagent: "Inspect auth (@explore subagent)" }))
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Permission required")
    expect(frame).toContain("Subagent: Inspect auth (@explore subagent)")
  } finally {
    app.renderer.destroy()
  }
})

test("the mini permission footer has no subagent line when the ask names none", async () => {
  const app = await render(request({}))
  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Subagent:")
  } finally {
    app.renderer.destroy()
  }
})
