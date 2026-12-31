import { BusEvent } from "@opencode-ai/bus/bus-event"
import { SessionID } from "@opencode-ai/core/session/schema"
import z from "zod"
import { Task, TaskEventKind } from "./schema"

export const Created = BusEvent.define(
  "task.created",
  z.object({
    sessionID: SessionID.zod,
    task: Task,
  }),
)

// `kind` narrows the lifecycle transition that produced this event. `created`
// is excluded -- new rows ride [[Created]] so external consumers can split
// "row appeared" from "row mutated" without an if-kind branch (matching
// supervisor.registered vs supervisor.status).
export const UpdatedKind = TaskEventKind.exclude(["created"])
export type UpdatedKind = z.infer<typeof UpdatedKind>

export const Updated = BusEvent.define(
  "task.updated",
  z.object({
    sessionID: SessionID.zod,
    task: Task,
    kind: UpdatedKind,
  }),
)

// Hordecode-own (UXEYE G12): compact on-screen state of a session's /contract, mirroring session.goal.
// No evidence, hashes or command output; `contract` is absent once the contract is cleared.
export const ContractUpdated = BusEvent.define(
  "session.contract",
  z.object({
    sessionID: SessionID.zod,
    contract: z
      .object({
        id: z.string(),
        objective: z.string(),
        status: z.string(),
        reason: z.string().optional(),
        passed: z.number(),
        total: z.number(),
        reentries: z.number(),
        unattended: z.boolean(),
      })
      .optional(),
  }),
)
