// Tool descriptions match what the code does. Source-level checks.

import { describe, expect, test } from "bun:test"
import path from "node:path"

const toolDir = path.join(import.meta.dir, "../../src/tool")
const sessionDir = path.join(import.meta.dir, "../../src/session")
const memoryDir = path.join(import.meta.dir, "../../../memory/src")

const sessionTool = await Bun.file(path.join(toolDir, "session.ts")).text()
const sessionDoc = await Bun.file(path.join(toolDir, "session.txt")).text()
const supervisorDoc = await Bun.file(path.join(toolDir, "supervisor.txt")).text()
const writeDoc = await Bun.file(path.join(toolDir, "write.txt")).text()
const workflowDoc = await Bun.file(path.join(toolDir, "workflow.txt")).text()
const memoryInstructions = await Bun.file(path.join(sessionDir, "memory-instructions.ts")).text()
const memoryService = await Bun.file(path.join(memoryDir, "service.ts")).text()

const emDash = String.fromCharCode(0x2014)
const enDash = String.fromCharCode(0x2013)
const rightArrow = String.fromCharCode(0x2192)
const ellipsis = String.fromCharCode(0x2026)
const sectionSign = String.fromCharCode(0xa7)
const middleDot = String.fromCharCode(0xb7)

describe("tool description contracts", () => {
  test("memory tool does not claim adaptive IDF, which this build does not run", async () => {
    // memory_recall was retired into the memory tool (0.1.6 phase 4); the contract moves with it.
    expect(memoryService.includes("fts5vocab virtual table is not available")).toBe(true)
    const memorySource =
      (await Bun.file(path.join(toolDir, "memory.ts")).text()) + (await Bun.file(path.join(toolDir, "memory.txt")).text())
    expect(memorySource.includes("adaptive IDF")).toBe(false)
  })

  test("session list doc matches the list output", () => {
    const listDocLine = sessionDoc.split("\n").find((line) => line.includes("- list:")) ?? ""
    // Child-session list output (session.ts): one line per child, `${id} -- ${title}`.
    const listOutputLine = sessionTool.split("\n").find((line) => line.includes("c.id} -- ${c.title}")) ?? ""
    expect(listOutputLine.length).toBeGreaterThan(0)
    expect(listDocLine.includes("id -- title")).toBe(true)
    const docPromisesMode = listDocLine.includes("mode")
    const outputCarriesMode = listOutputLine.includes("mode")
    expect(docPromisesMode && !outputCarriesMode).toBe(false)
  })

  test("write doc does not claim a read-first enforcement the tool lacks", () => {
    expect(writeDoc.includes("does not enforce a prior read")).toBe(true)
    expect(writeDoc.includes("MUST use the Read tool first")).toBe(false)
    expect(writeDoc.includes("This tool will fail if you did not read the file first")).toBe(false)
  })

  test("new teaching text keeps em dashes, arrows, ellipses, section signs and middle dots ASCII", () => {
    for (const source of [memoryInstructions, workflowDoc, supervisorDoc]) {
      expect(source.includes(emDash)).toBe(false)
      expect(source.includes(enDash)).toBe(false)
      expect(source.includes(rightArrow)).toBe(false)
    }
    // Ellipses and section signs slipped through the dash/arrow sweep once; hold supervisor.txt to them too.
    expect(supervisorDoc.includes(ellipsis)).toBe(false)
    expect(supervisorDoc.includes(sectionSign)).toBe(false)
    // The memory instructions carried a section sign and a middle dot; hold that file to both.
    expect(memoryInstructions.includes(sectionSign)).toBe(false)
    expect(memoryInstructions.includes(middleDot)).toBe(false)
  })

  test("supervisor doc sends ordinary work to spawn and reserves run for a tiny blocking lookup", () => {
    expect(supervisorDoc.replace(/\s+/g, " ").includes("NEVER use `run` for ordinary analysis, review, or implementation work")).toBe(true)
  })

  test("supervisor operation list names every valid action, including models", () => {
    const opsStart = supervisorDoc.indexOf("## Operations")
    const opsEnd = supervisorDoc.indexOf("## When to use")
    expect(opsStart).toBeGreaterThanOrEqual(0)
    expect(opsEnd).toBeGreaterThan(opsStart)
    const opsSection = supervisorDoc.slice(opsStart, opsEnd)
    expect(opsSection.includes("- models:")).toBe(true)
  })
})
