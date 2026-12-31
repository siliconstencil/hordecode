import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { fileTreeSelectedTextColor } from "../../src/feature-plugins/system/diff-viewer-file-tree"

const base = {
  background: RGBA.fromHex("#000000"),
  backgroundPanel: "#111111",
  backgroundElement: "#333333",
  primary: RGBA.fromHex("#a32020"),
  secondary: "#0088ff",
  selectedListItemText: "#ffffff",
  text: RGBA.fromHex("#ffffff"),
  textMuted: RGBA.fromHex("#888888"),
  error: "#ff0000",
}

test("diff file tree selected text prefers primaryText over primary", () => {
  const primaryText = RGBA.fromHex("#e8695d")
  expect(fileTreeSelectedTextColor({ ...base, primaryText })).toEqual(primaryText)
})

test("diff file tree selected text falls back to primary without primaryText", () => {
  expect(fileTreeSelectedTextColor(base)).toEqual(base.primary)
})
