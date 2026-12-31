import { expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { Glob } from "../../src/util/glob"

test("scan returns files in one fixed order", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "glob-order-"))
  for (const name of ["z", "b", "a", "m", "c"]) await Bun.write(path.join(dir, name, "SKILL.md"), name)
  const expected = ["a", "b", "c", "m", "z"].map((name) => path.join(name, "SKILL.md"))
  for (let i = 0; i < 20; i++) expect(await Glob.scan("**/SKILL.md", { cwd: dir })).toEqual(expected)
  expect(Glob.scanSync("**/SKILL.md", { cwd: dir })).toEqual(expected)
})
