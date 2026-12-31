import { expect, test } from "bun:test"
import path from "node:path"

test("suite run ignores HORDECODE_DISABLE_CLAUDE_CODE_SKILLS from the caller shell", () => {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, "test", "./test/preload-env.fixture.ts"],
    cwd: path.resolve(import.meta.dir, ".."),
    env: { ...process.env, HORDECODE_DISABLE_CLAUDE_CODE_SKILLS: "1" },
    stdout: "pipe",
    stderr: "pipe",
  })
  const output = proc.stdout.toString() + proc.stderr.toString()
  expect(output).toContain("1 pass")
  expect(proc.exitCode).toBe(0)
})
