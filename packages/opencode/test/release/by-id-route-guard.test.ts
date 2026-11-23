import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SessionPaths } from "@/server/routes/instance/httpapi/groups/session"

// G6: every session-scoped HTTP route that takes a session id runs the SX1/SX3
// directory admission. The route list is derived from the endpoint declarations,
// not copied, so a new route without the guard fails the gate. The two routes
// outside the session group (TUI select, workflow list) are checked separately.
const here = import.meta.dir
const httpapi = join(here, "../../src/server/routes/instance/httpapi")
const groups = readFileSync(join(httpapi, "groups/session.ts"), "utf8")
const sessionHandlers = readFileSync(join(httpapi, "handlers/session.ts"), "utf8")
const tuiHandlers = readFileSync(join(httpapi, "handlers/tui.ts"), "utf8")
const workflowHandlers = readFileSync(join(httpapi, "handlers/workflow.ts"), "utf8")

const GUARD = /requireSession\(|inScope\(/

function blocks(text: string, marker: RegExp) {
  const found = [...text.matchAll(marker)]
  const out = new Map<string, string>()
  for (let i = 0; i < found.length; i++) {
    const start = found[i].index!
    const end = i + 1 < found.length ? found[i + 1].index! : text.length
    out.set(found[i][1], text.slice(start, end))
  }
  return out
}

const endpoints = [...groups.matchAll(/HttpApiEndpoint\.\w+\("([^"]+)",\s*SessionPaths\.(\w+)/g)].map((match) => ({
  name: match[1],
  path: SessionPaths[match[2] as keyof typeof SessionPaths],
  key: match[2],
}))
const sessionScoped = endpoints.filter((endpoint) => endpoint.path.includes(":sessionID"))
const handlers = blocks(sessionHandlers, /^    const (\w+) = Effect\.fn\(/gm)

describe("G6 by-id route guard coverage", () => {
  test("every session-scoped session route calls the admission guard", () => {
    const missing: string[] = []
    for (const endpoint of sessionScoped) {
      const body = handlers.get(endpoint.name)
      if (!body || !GUARD.test(body)) missing.push(`${endpoint.name} (${endpoint.key})`)
    }
    expect(missing).toEqual([])
  })

  test("the TUI select and workflow list routes call the admission guard", () => {
    const tui = blocks(tuiHandlers, /^    const (\w+) = Effect\.fn\(/gm)
    const workflow = blocks(workflowHandlers, /^    const (\w+) = Effect\.fn\(/gm)
    expect(GUARD.test(tui.get("selectSession") ?? "")).toBe(true)
    expect(GUARD.test(workflow.get("list") ?? "")).toBe(true)
  })

  test("the derived inventory matches the release-gate count", () => {
    // share and unshare register on the same path, so they are two endpoints.
    expect(sessionScoped.length).toBe(28)
    expect(sessionScoped.length + 2).toBe(30)
  })
})
