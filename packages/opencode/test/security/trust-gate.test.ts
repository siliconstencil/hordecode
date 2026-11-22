import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { revokeTrust } from "@opencode-ai/project/workspace-trust"
import { GlobalBus } from "../../src/bus/global"
import { TrustGate } from "../../src/project/trust-gate"
import { testTmpRoot, trackTmpdir } from "../fixture/fixture"

// K5: the one boundary rule answers from the real trust store with no boot and no
// instance context. Fixtures live under os.tmpdir() (HORDECODE_TEST_TMP overrides) and
// every trusted root is revoked after the test, so the shared per-process store does
// not leak into a sibling case.

const dirs: string[] = []
const roots: string[] = []

async function scratch(): Promise<string> {
  const dir = trackTmpdir(await fs.realpath(await fs.mkdtemp(path.join(testTmpRoot(), "k5-gate-"))))
  dirs.push(dir)
  return dir
}

async function trust(root: string) {
  await TrustGate.trust(root)
  roots.push(root)
}

// The pre-change tree has no cache to reset; guard the call so a semantic assertion can
// fail first (the N3 case below is the one that proves the realpath fix on its own).
function reset() {
  if (typeof TrustGate._resetMayRunCache === "function") TrustGate._resetMayRunCache()
}

afterEach(async () => {
  for (const root of roots.splice(0)) await revokeTrust(root).catch(() => undefined)
  reset()
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

describe("mayRunFrom", () => {
  test("mayRunFrom allows a file inside a trusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    await fs.mkdir(root)
    const file = path.join(root, "hordecode.json")
    await Bun.write(file, "{}")
    await trust(root)
    reset()

    expect(TrustGate.mayRunFrom(file)).toBe(true)
    expect(TrustGate.mayRunFrom(root)).toBe(true)
  })

  test("mayRunFrom denies an ancestor of the trusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    await fs.mkdir(root)
    const file = path.join(root, "hordecode.json")
    await Bun.write(file, "{}")
    await trust(root)
    reset()

    expect(TrustGate.mayRunFrom(path.join(base, "hordecode.json"))).toBe(false)
    expect(TrustGate.mayRunFrom(base)).toBe(false)
  })

  test("mayRunFrom denies a sibling of the trusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const sibling = path.join(base, "sibling")
    await fs.mkdir(root)
    await fs.mkdir(sibling)
    await trust(root)
    reset()

    expect(TrustGate.mayRunFrom(path.join(sibling, "hordecode.json"))).toBe(false)
  })

  test("mayRunFrom allows a user-owned dir by realpath", async () => {
    const base = await scratch()
    const link = path.join(base, "config-link")
    await fs.symlink(Global.Path.config, link)
    reset()

    // The lexical path is not user-owned; its real target is (N3).
    expect(TrustGate.isUserOwned(link)).toBe(true)
    expect(TrustGate.mayRunFrom(path.join(link, "hordecode.json"))).toBe(true)
  })

  test("mayRunFrom follows a symlinked source to its real target", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const configs = path.join(root, "configs")
    const elsewhere = path.join(base, "elsewhere")
    await fs.mkdir(configs, { recursive: true })
    await fs.mkdir(elsewhere)
    await Bun.write(path.join(configs, "hordecode.json"), "{}")
    const link = path.join(elsewhere, "hordecode.json")
    await fs.symlink(path.join(configs, "hordecode.json"), link)
    await trust(root)
    reset()

    // The link's parent is outside every trusted root; the file it points at is inside.
    expect(TrustGate.mayRunFrom(link)).toBe(true)
    expect(TrustGate.mayRunFrom(elsewhere)).toBe(false)
  })

  // K6 (ruling 5): the resolved directory is cached for the real 1 s TTL. Removing the
  // record directly on disk (no in-process trust() call, so no cache clear) stays
  // invisible inside the window and is seen once the TTL expires.
  test("the may-run cache expires after its TTL", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    await fs.mkdir(root)
    const file = path.join(root, "hordecode.json")
    await Bun.write(file, "{}")
    await trust(root)
    reset()

    expect(TrustGate.mayRunFrom(file)).toBe(true)

    const store = path.join(Global.Path.data, "trusted-workspaces.json")
    const parsed = JSON.parse(await fs.readFile(store, "utf8")) as { trustedPaths?: string[] }
    const key = await fs.realpath(root)
    await Bun.write(
      store,
      JSON.stringify({ ...parsed, trustedPaths: (parsed.trustedPaths ?? []).filter((entry) => entry !== key) }),
    )

    // The cached true answer stands after the record is gone, until the TTL expires.
    expect(TrustGate.mayRunFrom(file)).toBe(true)
    await Bun.sleep(1_100)
    expect(TrustGate.mayRunFrom(file)).toBe(false)
  })

  test("allowed answers the trusted store when no boot decision was recorded", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const subdir = path.join(root, "packages", "nested")
    const sibling = path.join(base, "sibling")
    await fs.mkdir(subdir, { recursive: true })
    await fs.mkdir(sibling)
    await trust(root)
    reset()

    // No InstanceStore.boot ran for either directory: the memo has no decision.
    expect(await TrustGate.allowed({ directory: subdir, worktree: subdir })).toBe(true)
    expect(await TrustGate.allowed({ directory: sibling, worktree: sibling })).toBe(false)
  })
})

describe("mayRunFrom location rule", () => {
  test("a symlinked command inside a trusted root is allowed though its real target is outside", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const outside = path.join(base, "tools")
    await fs.mkdir(path.join(root, ".venv", "bin"), { recursive: true })
    await fs.mkdir(outside)
    const real = path.join(outside, "python")
    await Bun.write(real, "")
    const link = path.join(root, ".venv", "bin", "python")
    await fs.symlink(real, link)
    await trust(root)
    reset()

    expect(TrustGate.mayRunCommand(root, "./.venv/bin/python", root)).toBe(true)
  })

  test("a symlink in an untrusted project is allowed only by its real trusted target", async () => {
    const base = await scratch()
    const untrusted = path.join(base, "untrusted")
    const trusted = path.join(base, "trusted")
    await fs.mkdir(untrusted)
    await fs.mkdir(trusted)
    const real = path.join(trusted, "tool")
    await Bun.write(real, "")
    const link = path.join(untrusted, "tool")
    await fs.symlink(real, link)
    await trust(trusted)
    reset()

    // Rule: lexical OR real location inside a trusted root; here only the real
    // location is trusted, so the untrusted symlink runs the trusted code.
    expect(TrustGate.mayRunFrom(link)).toBe(true)
  })
})

describe("mayRunCommand with a project root", () => {
  test("denies an absolute project command in an untrusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const bin = path.join(root, "bin", "tool")
    await fs.mkdir(path.dirname(bin), { recursive: true })
    await Bun.write(bin, "")
    reset()

    expect(TrustGate.mayRunCommand(root, bin, root)).toBe(false)
    expect(TrustGate.mayRunCommand(root, "./bin/tool", root)).toBe(false)
  })

  test("allows an absolute project command in a trusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const bin = path.join(root, "bin", "tool")
    await fs.mkdir(path.dirname(bin), { recursive: true })
    await Bun.write(bin, "")
    await trust(root)
    reset()

    expect(TrustGate.mayRunCommand(root, bin, root)).toBe(true)
    expect(TrustGate.mayRunCommand(root, "./bin/tool", root)).toBe(true)
  })

  test("leaves an absolute command outside the project alone", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    await fs.mkdir(root)
    reset()

    expect(TrustGate.mayRunCommand(root, "/usr/bin/env", root)).toBe(true)
  })

  test("denies a relative command outside the project in an untrusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const outside = path.join(base, "outside")
    await fs.mkdir(root)
    await fs.mkdir(outside)
    await Bun.write(path.join(outside, "tool"), "")
    reset()

    expect(TrustGate.mayRunCommand(root, "../outside/tool", root)).toBe(false)
  })
})

describe("warnDenied", () => {
  test("emits the warning through the log sink", () => {
    const seen: string[] = []
    TrustGate._setWarnSink?.((message) => seen.push(message))
    try {
      const target = path.join(testTmpRoot(), `tg1-sink-${Date.now()}`)
      TrustGate.warnDenied(target)
      expect(seen.some((line) => line.includes(target) && line.includes("--trust"))).toBe(true)
    } finally {
      TrustGate._setWarnSink?.(undefined)
    }
  })

  test("drains buffered warnings once for TUI replay", () => {
    const seen: string[] = []
    TrustGate._setWarnSink((message) => seen.push(message))
    try {
      const target = path.join(testTmpRoot(), `tg1-drain-${Date.now()}`)
      TrustGate.warnDenied(target)
      const first = TrustGate._drainWarnings()
      expect(first.denied.some((line) => line.includes(target))).toBe(true)
      expect(TrustGate._drainWarnings().denied).toEqual([])
    } finally {
      TrustGate._setWarnSink(undefined)
    }
    expect(seen.length).toBeGreaterThan(0)
  })

  test("writes the warning to stderr outside the TUI", () => {
    delete process.env["HORDECODE_TUI"]
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      const target = path.join(testTmpRoot(), `tg1-warn-${Date.now()}`)
      TrustGate.warnDenied(target)
      const lines = stderr.mock.calls.map((call) => String(call[0]))
      expect(lines.some((line) => line.startsWith("warning: ") && line.includes(target) && line.includes("--trust"))).toBe(true)
    } finally {
      stderr.mockRestore()
    }
  })

  test("TUI mode publishes a toast and writes no stderr", () => {
    process.env["HORDECODE_TUI"] = "1"
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true)
    const publish = spyOn(GlobalBus, "emit")
    try {
      const target = path.join(testTmpRoot(), `tg1-tui-${Date.now()}`)
      TrustGate.warnDenied(target)
      expect(stderr).not.toHaveBeenCalled()
      expect(publish).toHaveBeenCalled()
      const first = publish.mock.calls[0] as unknown[]
      expect(first[0]).toBe("event")
      expect((first[1] as { payload: { type: string } }).payload.type).toBe("tui.toast.show")
      expect(JSON.stringify(first[1])).toContain(target)
    } finally {
      publish.mockRestore()
      stderr.mockRestore()
      delete process.env["HORDECODE_TUI"]
    }
  })
})

describe("mayRunCommand absolute symlinks", () => {
  test("denies an absolute symlink in an untrusted project whose target is outside", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const outside = path.join(base, "outside")
    await fs.mkdir(root)
    await fs.mkdir(outside)
    const real = path.join(outside, "tool")
    await Bun.write(real, "")
    const link = path.join(root, "tool")
    await fs.symlink(real, link)
    reset()

    expect(TrustGate.mayRunCommand(root, link, root)).toBe(false)
    expect(TrustGate.mayRunCommand(root, "./tool", root)).toBe(false)
  })

  test("allows the same symlink inside a trusted root", async () => {
    const base = await scratch()
    const root = path.join(base, "project")
    const outside = path.join(base, "outside")
    await fs.mkdir(root)
    await fs.mkdir(outside)
    const real = path.join(outside, "tool")
    await Bun.write(real, "")
    const link = path.join(root, "tool")
    await fs.symlink(real, link)
    await trust(root)
    reset()

    expect(TrustGate.mayRunCommand(root, link, root)).toBe(true)
    expect(TrustGate.mayRunCommand(root, "./tool", root)).toBe(true)
  })
})
