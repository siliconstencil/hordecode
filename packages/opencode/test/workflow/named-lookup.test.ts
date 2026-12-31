import { expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { listNamedWorkflows, lookupNamedWorkflow, validateWorkflowInput } from "@/tool/workflow"
import { BuiltinWorkflow } from "@opencode-ai/workflow/builtin"
import { tmpdir } from "../fixture/fixture"

const HELLO = [`export const meta = { name: "hello", description: "saved probe" }`, `return "hello"`].join("\n")

// Lookup order: built-in first, then .hordecode/workflows/<name>.js, else null.
test("named workflow lookup: built-in wins, then saved file, then not found", async () => {
  // K3: a saved workflow under the project is project code; without a trust decision
  // lookup denies it. Record the decision the boot path writes for this temp project.
  await using tmp = await tmpdir({ trust: true })
  const root = tmp.path
  await fs.mkdir(path.join(root, ".hordecode", "workflows"), { recursive: true })
  await fs.writeFile(path.join(root, ".hordecode", "workflows", "hello.js"), HELLO)
  await fs.writeFile(path.join(root, ".hordecode", "workflows", "deep-research.js"), "SHADOW")

  expect(await lookupNamedWorkflow("hello", root, root)).toBe(HELLO)
  expect(await lookupNamedWorkflow("deep-research", root, root)).toBe(BuiltinWorkflow.get("deep-research")!.script)
  expect(await lookupNamedWorkflow("missing-wf", root, root)).toBeNull()
})

test("workflow list: built-ins with a one-line purpose, then trusted saved files, built-in names win", async () => {
  await using tmp = await tmpdir({ trust: true })
  const root = tmp.path
  await fs.mkdir(path.join(root, ".hordecode", "workflows"), { recursive: true })
  await fs.mkdir(path.join(root, ".claude", "workflows"), { recursive: true })
  await fs.writeFile(path.join(root, ".hordecode", "workflows", "hello.js"), HELLO)
  await fs.writeFile(path.join(root, ".hordecode", "workflows", "deep-research.js"), "SHADOW")
  await fs.writeFile(path.join(root, ".claude", "workflows", "hello.js"), "SECOND")
  await fs.writeFile(path.join(root, ".claude", "workflows", "broken.js"), "no meta here")
  await fs.writeFile(path.join(root, ".claude", "workflows", "notes.txt"), "ignored")

  const list = await listNamedWorkflows(root, root)
  const builtins = BuiltinWorkflow.list().map((w) => w.name)
  expect(list.slice(0, builtins.length).map((w) => w.name)).toEqual(builtins)
  for (const w of list) {
    expect(w.purpose.length).toBeGreaterThan(0)
    expect(w.purpose).not.toContain("\n")
    expect(w.purpose.length).toBeLessThanOrEqual(160)
  }
  const saved = list.filter((w) => w.source === "saved")
  expect(saved).toEqual([
    { name: "hello", purpose: "saved probe", source: "saved" },
    { name: "broken", purpose: "(no valid meta description)", source: "saved" },
  ])
  expect(list.filter((w) => w.name === "deep-research")).toHaveLength(1)
})

test("workflow list: a saved file in an untrusted project is not listed", async () => {
  await using tmp = await tmpdir()
  const root = tmp.path
  await fs.mkdir(path.join(root, ".hordecode", "workflows"), { recursive: true })
  await fs.writeFile(path.join(root, ".hordecode", "workflows", "hello.js"), HELLO)
  const list = await listNamedWorkflows(root, root)
  expect(list.some((w) => w.name === "hello")).toBe(false)
  expect(list.length).toBe(BuiltinWorkflow.list().length)
})

test("workflow list validation: run-only fields are refused", () => {
  expect(validateWorkflowInput({ operation: "list" } as never)).toBeUndefined()
  expect(validateWorkflowInput({ operation: "list", workspace: "/x" } as never)).toBeUndefined()
  expect(validateWorkflowInput({ operation: "list", name: "harness" } as never)?.message).toContain("do not apply to list")
  expect(validateWorkflowInput({ operation: "list", run_id: "r" } as never)?.message).toContain("do not apply to list")
})

test("workflow list: an untrusted nearest file hides a same-named higher one, as run does", async () => {
  await using outer = await tmpdir({ trust: true })
  const inner = path.join(outer.path, "sub")
  await fs.mkdir(path.join(inner, ".hordecode", "workflows"), { recursive: true })
  await fs.mkdir(path.join(outer.path, ".hordecode", "workflows"), { recursive: true })
  await fs.writeFile(path.join(outer.path, ".hordecode", "workflows", "hello.js"), HELLO)
  await fs.writeFile(path.join(inner, ".hordecode", "workflows", "hello.js"), HELLO)
  const listed = (await listNamedWorkflows(inner, outer.path)).filter((w) => w.name === "hello")
  const runnable = await lookupNamedWorkflow("hello", inner, outer.path)
  expect(listed.length === 1).toBe(runnable !== null)
})
