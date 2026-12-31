import { expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { TerminalColors } from "@opentui/core"
import { DEFAULT_THEMES, addTheme, allThemes, hasTheme, resolveTheme, terminalMode } from "../src/theme"
import { discoverThemes } from "../src/context/theme"
import { agentColor } from "../src/context/local"
import { tmpdir } from "./fixture/fixture"

test("addTheme writes into module theme store", () => {
  const name = `plugin-theme-${Date.now()}`
  expect(addTheme(name, DEFAULT_THEMES.hordecode)).toBe(true)
  expect(allThemes()[name]).toBeDefined()
})

test("addTheme keeps first theme for duplicate names", () => {
  const name = `plugin-theme-keep-${Date.now()}`
  const one = structuredClone(DEFAULT_THEMES.hordecode)
  const two = structuredClone(DEFAULT_THEMES.hordecode)
  one.theme.primary = "#101010"
  two.theme.primary = "#fefefe"

  expect(addTheme(name, one)).toBe(true)
  expect(addTheme(name, two)).toBe(false)
  expect(allThemes()[name]!.theme.primary).toBe("#101010")
})

test("addTheme ignores entries without a theme object", () => {
  const name = `plugin-theme-invalid-${Date.now()}`
  expect(addTheme(name, { defs: { a: "#ffffff" } })).toBe(false)
  expect(allThemes()[name]).toBeUndefined()
})

test("hasTheme checks theme presence", () => {
  const name = `plugin-theme-has-${Date.now()}`
  expect(hasTheme(name)).toBe(false)
  expect(addTheme(name, DEFAULT_THEMES.hordecode)).toBe(true)
  expect(hasTheme(name)).toBe(true)
})

test("resolveTheme rejects circular color refs", () => {
  const item = structuredClone(DEFAULT_THEMES.hordecode)
  item.defs = { ...item.defs, one: "two", two: "one" }
  item.theme.primary = "one"
  expect(() => resolveTheme(item, "dark")).toThrow("Circular color reference")
})

function terminalColors(defaultBackground: string | null, palette: Array<string | null> = []): TerminalColors {
  return {
    palette,
    defaultForeground: null,
    defaultBackground,
    cursorColor: null,
    mouseForeground: null,
    mouseBackground: null,
    tekForeground: null,
    tekBackground: null,
    highlightBackground: null,
    highlightForeground: null,
  }
}

test("terminalMode derives mode from refreshed background", () => {
  expect(terminalMode(terminalColors("#fbf1c7"))).toBe("light")
  expect(terminalMode(terminalColors("#1a1b26"))).toBe("dark")
})

test("terminalMode does not derive mode from ANSI slot zero", () => {
  expect(terminalMode(terminalColors(null, ["#000000"]))).toBeUndefined()
})

test("custom theme precedence follows directory order", async () => {
  await using tmp = await tmpdir()
  const global = path.join(tmp.path, "global")
  const project = path.join(tmp.path, "project")
  await mkdir(path.join(global, "themes"), { recursive: true })
  await mkdir(path.join(project, "themes"), { recursive: true })
  await writeFile(path.join(global, "themes", "custom.json"), JSON.stringify({ source: "global" }))
  await writeFile(path.join(project, "themes", "custom.json"), JSON.stringify({ source: "project" }))

  await expect(discoverThemes([global, project])).resolves.toEqual({ custom: { source: "project" } })
})

function lum(c: { r: number; g: number; b: number }) {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
}
function ratio(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

for (const mode of ["dark", "light"] as const) {
  test(`hordecode ${mode}: text and agent colours reach 4.5:1 on the background`, () => {
    const t = resolveTheme(DEFAULT_THEMES.hordecode, mode)
    for (const key of [
      "primaryText",
      "advisor",
      "agentBuild",
      "agentPlan",
      "agentResearch",
      "agentMax",
      "info",
      "success",
      "warning",
      "error",
      "text",
      "textMuted",
      "markdownHeading",
      "syntaxKeyword",
    ] as const) {
      expect([key, ratio(t[key]!, t.background) >= 4.5]).toEqual([key, true])
    }
  })
  test(`hordecode ${mode}: syntaxFunction and syntaxVariable are distinct and reach 4.5:1`, () => {
    const t = resolveTheme(DEFAULT_THEMES.hordecode, mode)
    expect([t.syntaxFunction.r, t.syntaxFunction.g, t.syntaxFunction.b]).not.toEqual([
      t.syntaxVariable.r,
      t.syntaxVariable.g,
      t.syntaxVariable.b,
    ])
    expect(["syntaxFunction", ratio(t.syntaxFunction, t.background) >= 4.5]).toEqual(["syntaxFunction", true])
    expect(["syntaxVariable", ratio(t.syntaxVariable, t.background) >= 4.5]).toEqual(["syntaxVariable", true])
  })
}

test("primaryText and advisor fall back to primary and accent for other themes", () => {
  const t = resolveTheme(DEFAULT_THEMES.dracula, "dark")
  expect(t.primaryText).toEqual(t.primary)
  expect(t.advisor).toEqual(t.accent)
  expect(t.agentBuild).toBeUndefined()
  expect(t.agentPlan).toBeUndefined()
  expect(t.agentResearch).toBeUndefined()
  expect(t.agentMax).toBeUndefined()
})

const roleAgents = [
  { name: "build", color: "agentBuild" },
  { name: "explore" },
  { name: "general" },
  { name: "harness", color: "primary" },
  { name: "max", color: "agentMax" },
  { name: "plan", color: "agentPlan" },
  { name: "research", color: "agentResearch" },
]

const roleAgentsWithoutMax = roleAgents.filter((agent) => agent.name !== "max")

for (const [themeName, json] of Object.entries(DEFAULT_THEMES)) {
  if (themeName === "hordecode") continue
  for (const mode of ["dark", "light"] as const) {
    test(`${themeName} ${mode}: agent role colours keep the 1.19.6 selection`, () => {
      const t = resolveTheme(json, mode)
      expect({
        build: agentColor(t, roleAgents, "build"),
        plan: agentColor(t, roleAgents, "plan"),
        research: agentColor(t, roleAgents, "research"),
        max: agentColor(t, roleAgents, "max"),
        harness: agentColor(t, roleAgents, "harness"),
      }).toEqual({
        build: t.secondary,
        plan: t.error,
        research: t.accent,
        max: t.primary,
        harness: t.primary,
      })
      expect({
        build: agentColor(t, roleAgentsWithoutMax, "build"),
        plan: agentColor(t, roleAgentsWithoutMax, "plan"),
        research: agentColor(t, roleAgentsWithoutMax, "research"),
        harness: agentColor(t, roleAgentsWithoutMax, "harness"),
      }).toEqual({
        build: t.secondary,
        plan: t.primary,
        research: t.accent,
        harness: t.primary,
      })
    })
  }
}
