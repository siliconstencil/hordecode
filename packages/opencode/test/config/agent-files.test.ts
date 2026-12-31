import { expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import * as ConfigAgent from "../../src/config/agent"
import { tmpdir } from "../fixture/fixture"

const write = async (dir: string, name: string, head: string) => {
  await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
  await fs.writeFile(path.join(dir, name), `---\n${head}\n---\nDo it.\n`)
}

test("a wrong color in an agent or mode file does not stop the start", async () => {
  await using tmp = await tmpdir()
  await write(tmp.path, "agent/a.md", "description: x\ncolor: notacolor")
  await write(tmp.path, "mode/m.md", "description: x\ncolor: notacolor")
  await write(tmp.path, "agent/good.md", 'description: x\ncolor: "#ff0000"')
  const agents = await ConfigAgent.load(tmp.path)
  expect(agents.a?.description).toBe("x")
  expect(agents.a?.color).toBeUndefined()
  expect(agents.good?.color).toBe("#ff0000")
  expect((await ConfigAgent.loadMode(tmp.path)).m?.mode).toBe("primary")
})

test("any other wrong field in a mode file is an error, as in an agent file", async () => {
  await using tmp = await tmpdir()
  await write(tmp.path, "mode/m.md", "temperature: hot")
  await write(tmp.path, "agent/a.md", "temperature: hot")
  const failed = (load: Promise<unknown>) => load.then(() => "loaded", () => "failed")
  expect(await failed(ConfigAgent.loadMode(tmp.path))).toBe("failed")
  expect(await failed(ConfigAgent.load(tmp.path))).toBe("failed")
})
