import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

// The config loader accepts the HORDECODE_ and the OPENCODE_ names. Read in a child process: the flags are read once
// at import.
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function username(env: (dir: string) => Record<string, string>, project?: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "config-env-"))
  dirs.push(dir)
  await fs.writeFile(path.join(dir, "file.json"), JSON.stringify({ username: "from-file" }))
  await fs.mkdir(path.join(dir, "extra"))
  await fs.writeFile(path.join(dir, "extra", "opencode.json"), JSON.stringify({ username: "from-dir" }))
  if (project) await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({ username: project }))
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(HORDECODE|OPENCODE)_(CONFIG|PERMISSION|DISABLE)/.test(key)),
  )
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "fixtures", "print-username.ts")], {
    cwd: dir,
    env: { ...clean, HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), ...env(dir) },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  const line = out.split("\n").find((item) => item.startsWith("USERNAME="))
  if (!line) throw new Error(err.slice(-800) || out.slice(-800))
  return line.slice("USERNAME=".length)
}

for (const prefix of ["HORDECODE", "OPENCODE"]) {
  test(`${prefix}_CONFIG, _CONFIG_DIR and _CONFIG_CONTENT reach the loader`, async () => {
    expect(await username((dir) => ({ [`${prefix}_CONFIG`]: path.join(dir, "file.json") }))).toBe("from-file")
    expect(await username((dir) => ({ [`${prefix}_CONFIG_DIR`]: path.join(dir, "extra") }))).toBe("from-dir")
    expect(await username(() => ({ [`${prefix}_CONFIG_CONTENT`]: JSON.stringify({ username: "inline" }) }))).toBe(
      "inline",
    )
    const project = (dir: string) => ({ [`${prefix}_CONFIG`]: path.join(dir, "file.json") })
    expect(await username(project, "from-project")).toBe("from-project")
    expect(
      await username((dir) => ({ ...project(dir), [`${prefix}_DISABLE_PROJECT_CONFIG`]: "1" }), "from-project"),
    ).toBe("from-file")
  }, 30_000)
}

test("a permission variable that is not JSON is skipped, not fatal", async () => {
  expect(
    await username(() => ({
      HORDECODE_CONFIG_CONTENT: JSON.stringify({ username: "inline" }),
      HORDECODE_PERMISSION: "{not json",
    })),
  ).toBe("inline")
}, 30_000)

// A typo is only warned about; it does not refuse the file.
for (const extra of [{ peer: { enabled: true } }, { cron: {} }, { no_such_key: 1 }, { experimental: { no_such: true } }]) {
  test(`an extra key does not refuse the file: ${JSON.stringify(extra)}`, async () => {
    expect(
      await username(() => ({ HORDECODE_CONFIG_CONTENT: JSON.stringify({ username: "kept", ...extra }) })),
    ).toBe("kept")
  }, 30_000)
}

test("a wrong value is still refused", async () => {
  await expect(
    username(() => ({ HORDECODE_CONFIG_CONTENT: JSON.stringify({ username: 5, peer: { enabled: true } }) })),
  ).rejects.toThrow()
}, 30_000)
