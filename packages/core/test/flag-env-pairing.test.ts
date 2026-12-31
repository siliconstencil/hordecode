import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect } from "effect"
import path from "path"
import { Flag } from "../src/flag/flag"

// HORDECODE_ names first, OPENCODE_ names as fallback.
const read = <A>(config: Effect.Effect<A, unknown>, input: Record<string, string>) =>
  Effect.runPromise(
    config.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(input)))) as Effect.Effect<A>,
  )

type FlagSnapshot = {
  copy: boolean
  fff: boolean
  tokenEfficiency: boolean
  maxLineChars: number
  lineHeadKeep: number
  neverWorseMargin: number
  heuristic: boolean
}

const pairedKeys = [
  "HORDECODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT",
  "OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT",
  "HORDECODE_DISABLE_FFF",
  "OPENCODE_DISABLE_FFF",
  "HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY",
  "OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY",
  "HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS",
  "OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS",
  "HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP",
  "OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP",
  "HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN",
  "OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN",
  "HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC",
  "OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC",
]

function flagSnapshot(env: Record<string, string>): FlagSnapshot {
  const result = Bun.spawnSync([process.execPath, "run", path.join(import.meta.dir, "fixture", "flag-copy.ts")], {
    cwd: path.join(import.meta.dir, ".."),
    env: (() => {
      const base: Record<string, string | undefined> = { ...process.env, ...env }
      for (const key of pairedKeys) if (!(key in env)) delete base[key]
      return base
    })(),
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(result.exitCode).toBe(0)
  const lines = result.stdout.toString().trim().split("\n")
  return JSON.parse(lines[lines.length - 1]) as FlagSnapshot
}

function copyFlag(env: Record<string, string>) {
  return flagSnapshot(env).copy
}

describe("flag env pairing", () => {
  test("file watcher flags read HORDECODE_ first and OPENCODE_ as fallback", async () => {
    expect(await read(Flag.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER, { HORDECODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true" })).toBe(true)
    expect(await read(Flag.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER, { OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true" })).toBe(true)
    expect(await read(Flag.OPENCODE_EXPERIMENTAL_FILEWATCHER, { HORDECODE_EXPERIMENTAL_FILEWATCHER: "true" })).toBe(true)
    expect(await read(Flag.OPENCODE_EXPERIMENTAL_FILEWATCHER, {})).toBe(false)
  })

  test("copy-on-select honors an OPENCODE_-only setting and lets HORDECODE_ win", () => {
    expect(copyFlag({ OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT: "true" })).toBe(true)
    expect(copyFlag({ HORDECODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT: "false", OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT: "true" })).toBe(false)
  })

  test("OPENCODE_DISABLE_FFF reads HORDECODE_DISABLE_FFF first", () => {
    expect(flagSnapshot({ HORDECODE_DISABLE_FFF: "1" }).fff).toBe(true)
    expect(flagSnapshot({ OPENCODE_DISABLE_FFF: "1" }).fff).toBe(true)
    expect(flagSnapshot({ HORDECODE_DISABLE_FFF: "0", OPENCODE_DISABLE_FFF: "1" }).fff).toBe(false)
    expect(flagSnapshot({ HORDECODE_DISABLE_FFF: "1", OPENCODE_DISABLE_FFF: "0" }).fff).toBe(true)
  })

  test("token-efficiency booleans let HORDECODE_=0 veto OPENCODE_=1", () => {
    expect(flagSnapshot({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" }).tokenEfficiency).toBe(true)
    expect(flagSnapshot({ OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" }).tokenEfficiency).toBe(true)
    expect(
      flagSnapshot({
        HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "0",
        OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1",
      }).tokenEfficiency,
    ).toBe(false)
    expect(flagSnapshot({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "1" }).heuristic).toBe(true)
    expect(flagSnapshot({ OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "1" }).heuristic).toBe(true)
    expect(
      flagSnapshot({
        HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "0",
        OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "1",
      }).heuristic,
    ).toBe(false)
  })

  test("token-efficiency numbers keep the HORDECODE_ value or default", () => {
    expect(flagSnapshot({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS: "300" }).maxLineChars).toBe(300)
    expect(flagSnapshot({ OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS: "300" }).maxLineChars).toBe(300)
    expect(
      flagSnapshot({
        HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS: "0",
        OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_MAX_LINE_CHARS: "900",
      }).maxLineChars,
    ).toBe(500)
    expect(flagSnapshot({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP: "80" }).lineHeadKeep).toBe(80)
    expect(flagSnapshot({ OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP: "80" }).lineHeadKeep).toBe(80)
    expect(
      flagSnapshot({
        HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP: "0",
        OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_LINE_HEAD_KEEP: "80",
      }).lineHeadKeep,
    ).toBe(160)
    expect(flagSnapshot({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN: "50" }).neverWorseMargin).toBe(50)
    expect(flagSnapshot({ OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN: "50" }).neverWorseMargin).toBe(
      50,
    )
    expect(
      flagSnapshot({
        HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN: "0",
        OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_NEVER_WORSE_MARGIN: "50",
      }).neverWorseMargin,
    ).toBe(0)
  })
})
