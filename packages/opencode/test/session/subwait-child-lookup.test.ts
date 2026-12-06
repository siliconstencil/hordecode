// Live-layer proof that a main session sees running subagent children whose
// registry rows are keyed by the CHILD session id and linked only through
// Session.parent_id. Boots the real AppLayer (Database, Session, registry).
import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Session } from "@opencode-ai/core/session"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { run, ensureProject } from "../supervisor/supervisor-harness"

describe("active child lookup", () => {
  it("finds running subagent children keyed by their own session id", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* ensureProject
        const sessions = yield* Session.Service
        const registry = yield* SupervisorRegistryService.Service
        const main = yield* sessions.create({ title: "subwait main" })
        const child = yield* sessions.create({ title: "subwait child", parentID: main.id })
        const backgroundChild = yield* sessions.create({ title: "subwait background child", parentID: main.id })

        yield* registry.register({
          sessionID: child.id as SessionID,
          supervisorID: "general-1",
          mode: "subagent",
          parentSupervisorID: "main",
          agent: "general",
          description: "foreground subagent child",
          contextMode: "none",
          background: false,
          lifecycle: "ephemeral",
        })
        yield* registry.updateStatus(child.id as SessionID, "general-1", { status: "running" })

        yield* registry.register({
          sessionID: backgroundChild.id as SessionID,
          supervisorID: "general-2",
          mode: "subagent",
          parentSupervisorID: "main",
          agent: "general",
          description: "background subagent child",
          contextMode: "none",
          background: true,
          lifecycle: "ephemeral",
        })
        yield* registry.updateStatus(backgroundChild.id as SessionID, "general-2", { status: "running" })

        const children = yield* registry.listActiveChildren(main.id as SessionID, "main")
        const rendered = yield* registry.renderForAgent(main.id as SessionID)
        return { main, child, backgroundChild, children, rendered }
      }),
    )

    const foreground = out.children.find((c) => c.supervisorID === "general-1")
    expect(foreground).toBeDefined()
    expect(foreground!.sessionID).toBe(out.child.id)
    expect(out.children.map((c) => c.supervisorID).sort()).toEqual(["general-1", "general-2"])
    expect(out.children.every((c) => c.status === "running" || c.status === "pending")).toBe(true)

    expect(out.rendered).toContain("general-2")
    expect(out.rendered).not.toContain("general-1")
  }, 60_000)
})
