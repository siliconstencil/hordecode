import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { PartID } from "../../src/session/schema"
import { rollbackStepParts } from "../../src/session/processor"

const toolPart = (id: string, status: "pending" | "running" | "completed" | "error") =>
  ({
    id: PartID.make(id),
    type: "tool",
    tool: "bash",
    callID: id,
    state: { status },
  }) as unknown as SessionV1.Part

describe("rollbackStepParts", () => {
  test("keeps tool parts that left pending and removes the rest", async () => {
    const running = toolPart("prt_running", "running")
    const completed = toolPart("prt_completed", "completed")
    const pending = toolPart("prt_pending", "pending")
    const text = { id: PartID.make("prt_text"), type: "text", text: "hi" } as unknown as SessionV1.Part
    const stepStart = { id: PartID.make("prt_step"), type: "step-start" } as unknown as SessionV1.Part
    const parts = new Map<PartID, SessionV1.Part>([
      [running.id, running],
      [completed.id, completed],
      [pending.id, pending],
      [text.id, text],
      [stepStart.id, stepStart],
    ])
    const removed: PartID[] = []
    await Effect.runPromise(
      rollbackStepParts({
        partIDs: [running.id, completed.id, pending.id, text.id, stepStart.id],
        getPart: (partID) => Effect.succeed(parts.get(partID)),
        removePart: (partID) =>
          Effect.sync(() => {
            removed.push(partID)
          }),
      }),
    )
    expect(removed).toContain(pending.id)
    expect(removed).toContain(text.id)
    expect(removed).toContain(stepStart.id)
    expect(removed).not.toContain(running.id)
    expect(removed).not.toContain(completed.id)
  })
})
