import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Inbox } from "@opencode-ai/inbox"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { SessionPrompt } from "../../src/session/prompt"
import { Session } from "@/session/session"
import { SessionID } from "../../src/session/schema"
import { allowAll, it } from "./r6-harness"
import { has, lastRole, waitFor } from "./r6-helpers"
import { textOf, useConfig } from "./r6-ask-helpers"

describe("subagent model override", () => {
  it.instance(
    "supervisor send keeps the spawned child's model override and slice",
    () =>
      Effect.gen(function* () {
        const { llm } = yield* useConfig()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const inbox = yield* Inbox.Service
        const registry = yield* SupervisorRegistryService.Service

        const parent = yield* sessions.create({ title: "model override parent", permission: allowAll })

        yield* llm.toolMatch(
          (hit) => has(hit, "MODEL-PARENT-GO") && lastRole(hit) === "user" && !has(hit, "MODEL-CHILD-INITIAL"),
          "supervisor",
          {
            operation: {
              action: "spawn",
              subagent_type: "general",
              description: "model override child",
              prompt: "MODEL-CHILD-INITIAL",
              model: "test/other-model",
            },
          },
        )
        yield* llm.textMatch(
          (hit) => has(hit, "MODEL-CHILD-INITIAL") && !has(hit, "MODEL-PARENT-GO") && lastRole(hit) === "user",
          "CHILD-READY",
        )
        yield* llm.textMatch(
          (hit) => has(hit, "MODEL-PARENT-GO") && lastRole(hit) === "tool" && !has(hit, "PING-CHILD"),
          "PARENT-ACK",
        )
        yield* llm.textMatch(
          (hit) => has(hit, "PING-CHILD") && lastRole(hit) === "user",
          "CHILD-PONG",
        )

        yield* prompt.prompt({
          sessionID: parent.id,
          agent: "build",
          parts: [{ type: "text", text: "MODEL-PARENT-GO" }],
        })

        const child = yield* waitFor(
          "spawned subagent",
          registry.listChildren(parent.id).pipe(Effect.map((rows) => rows.find((row) => row.mode === "subagent"))),
        )
        const childSessionID = SessionID.make(child.sessionID)
        yield* waitFor(
          "spawned child idle",
          registry
            .get(childSessionID, child.supervisorID)
            .pipe(Effect.map((row) => (row?.status === "idle" && row.lastOutcome === "success" ? row : undefined))),
        )

        const initialInputs = yield* llm.inputs
        const initialRequest = initialInputs.find(
          (body) => has({ body }, "MODEL-CHILD-INITIAL") && !has({ body }, "MODEL-PARENT-GO"),
        )
        expect(initialRequest?.["model"]).toBe("other-model")

        const firstUser = (yield* sessions.messages({ sessionID: childSessionID, agentID: "*" })).find(
          (message) => message.info.role === "user" && textOf(message).includes("MODEL-CHILD-INITIAL"),
        )
        expect(firstUser).toBeDefined()

        const sent = yield* inbox.send({
          receiverSessionID: childSessionID,
          receiverSupervisorID: child.supervisorID,
          senderSessionID: parent.id,
          senderSupervisorID: "main",
          content: "PING-CHILD keep the override",
        })
        expect(sent.inboxID).toBeTruthy()

        yield* waitFor(
          "child pong",
          sessions.messages({ sessionID: childSessionID, agentID: "*" }).pipe(
            Effect.map((messages) =>
              messages.find((message) => message.info.role === "assistant" && textOf(message).includes("CHILD-PONG")),
            ),
          ),
        )

        const after = yield* sessions.messages({ sessionID: childSessionID, agentID: "*" })
        const drained = after.find(
          (message) => message.info.role === "user" && textOf(message).includes("PING-CHILD"),
        )
        expect(drained?.info.agentID).toBe(firstUser?.info.agentID)
        expect(drained?.info.agentID).toBe(child.supervisorID)

        const pong = after.find(
          (message) => message.info.role === "assistant" && textOf(message).includes("CHILD-PONG"),
        )
        expect(pong?.info.agentID).toBe(child.supervisorID)
        expect(pong?.info.role === "assistant" ? String(pong.info.providerID) : undefined).toBe("test")
        expect(pong?.info.role === "assistant" ? String(pong.info.modelID) : undefined).toBe("other-model")

        const pingRequests = (yield* llm.inputs).filter((body) => has({ body }, "PING-CHILD"))
        expect(pingRequests.length).toBeGreaterThan(0)
        expect(pingRequests.every((body) => body["model"] === "other-model")).toBe(true)
      }),
    60_000,
  )
})
