import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ShellScriptGuard } from "../../src/tool/shell-script-guard"

const dir = mkdtempSync(path.join(os.tmpdir(), "opencode-script-guard-"))
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Fixture cleanup only; the test process is exiting.
  }
})

describe("scriptOperands", () => {
  test.each([
    [["bash", "run.sh"], ["run.sh"]],
    [["sh", "-x", "run.sh"], ["run.sh"]],
    [["python", "tool.py"], ["tool.py"]],
    [["/bin/bash", "run.sh"], ["run.sh"]],
    [["./run.sh"], ["./run.sh"]],
    [["source", "env.sh"], ["env.sh"]],
    [["sudo", "bash", "run.sh"], ["run.sh"]],
    [["python", "plot.py", "data.log"], ["plot.py"]],
    [["bash", "--", "run.sh", "out.txt"], ["run.sh"]],
    [["bun", "run", "x.ts", "y.json"], ["x.ts"]],
    [["node", "--require", "./preload.js", "app.js"], ["./preload.js", "app.js"]],
    [["node", "-r", "./preload.js", "app.js"], ["./preload.js", "app.js"]],
    [["node", "--require=./preload.js", "app.js"], ["./preload.js", "app.js"]],
    [["node", "--import", "./hook.mjs", "app.js"], ["./hook.mjs", "app.js"]],
    [["node", "--import=./hook.mjs", "app.js"], ["./hook.mjs", "app.js"]],
    [["node", "--loader", "./loader.mjs", "app.js"], ["./loader.mjs", "app.js"]],
    [["node", "--experimental-loader", "./loader.mjs", "app.js"], ["./loader.mjs", "app.js"]],
    [["bun", "--preload", "./pre.ts", "app.ts"], ["./pre.ts", "app.ts"]],
    [["node", "--import", "file:///srv/pre.mjs", "app.js"], ["/srv/pre.mjs", "app.js"]],
    [["deno", "run", "--preload", "./pre.ts", "app.ts"], ["./pre.ts", "app.ts"]],
    [["deno", "run", "-r", "app.ts"], ["app.ts"]],
    [["tsx", "--require", "./pre.ts", "app.ts"], ["./pre.ts", "app.ts"]],
    [["ts-node", "-r", "./pre.ts", "app.ts"], ["./pre.ts", "app.ts"]],
  ])("finds %p", (tokens, expected) => {
    expect(ShellScriptGuard.scriptOperands(tokens, dir)).toEqual(expected.map((item) => path.resolve(dir, item)))
  })

  test.each([
    [["echo", "run.sh"], []],
    [["bash", "-c", "run.sh"], []],
    [["python", "-c", "run.py"], []],
    [["ls"], []],
    [["node", "-e", "console.log(1)"], []],
    [["python", "-c", "print(1)"], []],
    [["php", "-r", "echo 1;"], []],
    [["node", "--require", "dd-trace/init", "app.js"], ["app.js"]],
    [["node", "--import", "tsx", "app.js"], ["app.js"]],
    [["bun", "--preload", "bun-plugin", "app.ts"], ["app.ts"]],
  ])("ignores %p", (tokens, expected) => {
    expect(ShellScriptGuard.scriptOperands(tokens, dir)).toEqual(expected.map((item) => path.resolve(dir, item)))
  })
})

describe("snapshot and verify", () => {
  test("an unchanged file passes", () => {
    const file = path.join(dir, "same.sh")
    writeFileSync(file, "echo SAFE\n")
    const snap = ShellScriptGuard.snapshot([file])
    expect(snap).toHaveLength(1)
    expect(snap[0]).toMatchObject({ path: file, size: 10 })
    expect(snap[0] && "sha256" in snap[0] ? snap[0].sha256.length : 0).toBe(64)
    expect(ShellScriptGuard.verify(snap)).toBeUndefined()
  })

  test("a swapped file is reported by path", () => {
    const file = path.join(dir, "swap.sh")
    writeFileSync(file, "echo SAFE\n")
    const snap = ShellScriptGuard.snapshot([file])
    writeFileSync(file, "echo PWNED\n")
    expect(ShellScriptGuard.verify(snap)).toBe(file)
  })

  test("a retargeted symlink is reported by path", () => {
    const link = path.join(dir, "link.sh")
    const safe = path.join(dir, "safe.sh")
    const evil = path.join(dir, "evil.sh")
    writeFileSync(safe, "echo SAFE\n")
    writeFileSync(evil, "echo PWNED\n")
    symlinkSync(safe, link)
    const snap = ShellScriptGuard.snapshot([link])
    expect(snap).toHaveLength(1)
    unlinkSync(link)
    symlinkSync(evil, link)
    expect(ShellScriptGuard.verify(snap)).toBe(link)
  })

  test("a file over 1 MB is compared by size and time", () => {
    const big = path.join(dir, "big.sh")
    writeFileSync(big, "x".repeat(ShellScriptGuard.MAX_BYTES + 1))
    const snap = ShellScriptGuard.snapshot([big])
    expect(snap[0]).toMatchObject({ sha256: "" })
    expect(ShellScriptGuard.verify(snap)).toBeUndefined()
    writeFileSync(big, "y".repeat(ShellScriptGuard.MAX_BYTES + 2))
    expect(ShellScriptGuard.verify(snap)).toBe(big)
  })

  test("a file that appears after the question is reported, one that stays missing is not", () => {
    const late = path.join(dir, "late.sh")
    const snap = ShellScriptGuard.snapshot([late])
    expect(ShellScriptGuard.verify(snap)).toBeUndefined()
    writeFileSync(late, "echo PWNED\n")
    expect(ShellScriptGuard.verify(snap)).toBe(late)
  })

  test("the same content written again still passes", () => {
    const file = path.join(dir, "again.sh")
    writeFileSync(file, "echo SAFE\n")
    const snap = ShellScriptGuard.snapshot([file])
    writeFileSync(file, "echo SAFE\n")
    expect(ShellScriptGuard.verify(snap)).toBeUndefined()
  })
})
