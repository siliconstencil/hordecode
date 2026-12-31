import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { skin } from "../../src/feature-plugins/system/which-key"

function stub(theme: Record<string, unknown>) {
  return { theme: { current: theme } } as unknown as TuiPluginApi
}

test("which-key accent uses primaryText when the theme splits text from decoration", () => {
  const primary = RGBA.fromHex("#a32020")
  const primaryText = RGBA.fromHex("#e8695d")
  const s = skin(stub({ primary, primaryText }))
  expect(s.accent).toEqual(primaryText)
  expect(s.tab).toEqual(primary)
})

test("which-key accent falls back to primary for themes without primaryText", () => {
  const primary = RGBA.fromHex("#a32020")
  const s = skin(stub({ primary }))
  expect(s.accent).toEqual(primary)
  expect(s.tab).toEqual(primary)
})
