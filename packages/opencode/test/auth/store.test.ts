import { afterEach, describe, expect, test } from "bun:test"
import { Flock } from "@opencode-ai/shared/util/flock"
import fs from "fs/promises"
import path from "path"

const scratch = process.env.TMPDIR ?? path.join(import.meta.dir, "../../../../.tmp-noloss")
const homes: string[] = []

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await fs.chmod(path.join(home, "data"), 0o700).catch(() => {})
    await fs.rm(home, { recursive: true, force: true })
  }
})

async function makeHome() {
  const home = await fs.mkdtemp(path.join(scratch, "noloss-auth-"))
  homes.push(home)
  await fs.mkdir(path.join(home, "data"), { recursive: true })
  return home
}

function spawnWriter(home: string, provider: string, value: string, readonly = false) {
  return Bun.spawn(["bun", "run", path.join(import.meta.dir, "writer.ts"), provider, value], {
    cwd: path.join(import.meta.dir, "../.."),
    env: {
      ...process.env,
      HORDECODE_HOME: home,
      TMPDIR: scratch,
      ...(readonly ? { NOLOSS_READONLY_DATA: "1" } : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
}

async function waitWriter(proc: ReturnType<typeof spawnWriter>) {
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  const line = stdout.trim().split("\n").at(-1) ?? ""
  let result: { ok: boolean; tag?: string; message?: string } = { ok: false, tag: "NoOutput", message: stderr || stdout }
  try {
    result = JSON.parse(line)
  } catch {}
  return { code, result, stderr }
}

describe("auth store", () => {
  test("a concurrent writer merge survives a reader that held the lock", async () => {
    const home = await makeHome()
    const file = path.join(home, "data", "auth.json")
    Flock.setGlobal({ state: path.join(home, "state") })
    const lease = await Flock.acquire("auth.json", { timeoutMs: 5_000, ownerLiveness: true })
    const child = spawnWriter(home, "provider-a", "value-a")
    await Bun.sleep(1000)
    await fs.writeFile(file, JSON.stringify({ "provider-b": { type: "api", key: "value-b" } }), { mode: 0o600 })
    await lease.release()
    const { result, stderr } = await waitWriter(child)

    expect(stderr).toBe("")
    expect(result).toEqual({ ok: true })
    const data = JSON.parse(await fs.readFile(file, "utf8"))
    expect(data["provider-a"]).toEqual({ type: "api", key: "value-a" })
    expect(data["provider-b"]).toEqual({ type: "api", key: "value-b" })
  }, 20_000)

  test("writes preserve mode 0600", async () => {
    const home = await makeHome()
    const file = path.join(home, "data", "auth.json")
    const first = await waitWriter(spawnWriter(home, "provider-a", "value-a"))
    expect(first.result).toEqual({ ok: true })
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600)

    const second = await waitWriter(spawnWriter(home, "provider-b", "value-b"))
    expect(second.result).toEqual({ ok: true })
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    const data = JSON.parse(await fs.readFile(file, "utf8"))
    expect(Object.keys(data).sort()).toEqual(["provider-a", "provider-b"])
  }, 20_000)

  test("write failure surfaces a typed error with the reason", async () => {
    const home = await makeHome()
    const { result } = await waitWriter(spawnWriter(home, "provider-a", "value-a", true))

    expect(result.ok).toBe(false)
    expect(result.tag).toBe("AuthError")
    expect(result.message).toContain("Failed to write auth data")
    expect(result.message).toContain("permission denied")
    await expect(fs.stat(path.join(home, "data", "auth.json"))).rejects.toThrow()
  }, 20_000)

  test("a damaged auth.json is refused, not overwritten", async () => {
    const home = await makeHome()
    const file = path.join(home, "data", "auth.json")
    const damaged = '{"provider-a": {"type":"api","key":"k-a"}, "provider-b": {"ty'
    await fs.writeFile(file, damaged, { mode: 0o600 })
    const { result } = await waitWriter(spawnWriter(home, "provider-c", "value-c"))
    expect(result.ok).toBe(false)
    expect(result.tag).toBe("AuthError")
    expect(result.message).toContain("damaged")
    expect(await fs.readFile(file, "utf8")).toBe(damaged)
  }, 20_000)
})
