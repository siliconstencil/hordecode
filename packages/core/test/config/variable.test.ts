import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import path from "node:path"
import { ConfigVariable } from "@opencode-ai/core/config/variable"

describe("ConfigVariable.substitute", () => {
  test("reads {env:} from the provided env overlay", async () => {
    const result = await ConfigVariable.substitute({
      type: "virtual",
      source: "{}",
      dir: "/",
      text: '{ "key": "{env:OVERLAY_ONLY}" }',
      env: { OVERLAY_ONLY: "from-overlay" },
    })
    expect(result).toBe('{ "key": "from-overlay" }')
  })

  test("falls back to process.env when the overlay lacks the key", async () => {
    process.env.CONFIG_VARIABLE_FALLBACK = "from-process"
    try {
      const result = await ConfigVariable.substitute({
        type: "virtual",
        source: "{}",
        dir: "/",
        text: '{ "key": "{env:CONFIG_VARIABLE_FALLBACK}" }',
        env: {},
      })
      expect(result).toBe('{ "key": "from-process" }')
    } finally {
      delete process.env.CONFIG_VARIABLE_FALLBACK
    }
  })

  const run = (text: string, dir: string, env: Record<string, string>, refused?: string[]) =>
    ConfigVariable.substitute({
      type: "virtual",
      source: "{}",
      dir,
      text,
      env,
      ...(refused ? { confine: { refused: (token: string) => void refused.push(token) } } : {}),
    })

  test("an environment value never becomes a {file:} token", async () => {
    const dir = mkdtempSync(path.join(process.env.TMPDIR ?? ".", "config-variable-"))
    writeFileSync(path.join(dir, "secret.txt"), "leaked")
    writeFileSync(path.join(dir, "plain.txt"), "from-file {env:NAME}")
    const env = { TOKEN: "{file:secret.txt}", NAME: "plain.txt", HALF: "{file:" }
    expect(await run('"{env:TOKEN}"', dir, env)).toBe('"{file:secret.txt}"')
    expect(await run('"{env:HALF}secret.txt}"', dir, env)).toBe('"{file:secret.txt}"')
    // Still supported: {env:} inside a {file:} path. File content is text too.
    expect(await run('"{file:{env:NAME}}" "{env:NAME}"', dir, env)).toBe('"from-file {env:NAME}" "plain.txt"')
    expect(await run("// {file:missing.txt}\n{env:NAME}", dir, env)).toBe("// {file:missing.txt}\nplain.txt")
  })

  test("a confined config gets no environment value and no file content", async () => {
    const refused: string[] = []
    const text = '"{env:NAME}" "{file:a.txt}" "{file:{env:NAME}}"'
    expect(await run(text, "/", { NAME: "value" }, refused)).toBe('"" "" ""')
    expect(refused).toEqual(["{env:NAME}", "{file:a.txt}", "{file:{env:NAME}}"])
  })
})
