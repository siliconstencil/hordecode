// The background install of `@opencode-ai/plugin` once asked npm for the Hordecode product version, which is
// not published under that name, so it failed without a word. Both install sites use the version of the base.
import { describe, expect, test } from "bun:test"
import * as fs from "fs/promises"
import * as path from "path"
import { OpenCodePluginApiVersion } from "@opencode-ai/core/installation/version"

const SRC = path.resolve(import.meta.dir, "../../src/config")

describe("plugin background install version", () => {
  for (const file of ["config.ts", "tui.ts"])
    test(`config/${file} installs the plugin package at the base version`, async () => {
      const source = await fs.readFile(path.join(SRC, file), "utf-8")
      expect(source).toMatch(/name:\s*"@opencode-ai\/plugin",\s*version:\s*OpenCodePluginApiVersion,/)
      expect(source).not.toMatch(/InstallationPluginVersion/)
    })

  test("the plugin version follows the opencode base of the code", async () => {
    const manifest = await Bun.file(path.resolve(import.meta.dir, "../../package.json")).json()
    expect(OpenCodePluginApiVersion).toBe(manifest.hordecodeBase)
  })
})
