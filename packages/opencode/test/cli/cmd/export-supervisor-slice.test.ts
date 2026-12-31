import { describe, expect, it, spyOn } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { SessionID, MessageID } from "@/session/schema"
import { run } from "@/cli/cmd/export"

const sessionID = SessionID.make("ses_slice")

let messageCalls: { sessionID: SessionID; agentID?: string }[] = []

const main = {
  info: {
    id: MessageID.make("msg_main"),
    sessionID,
    role: "user",
    agent: "build",
    time: { created: 1 },
    model: { providerID: "provider", modelID: "model" },
  },
  parts: [],
}

const supervisor = {
  info: {
    id: MessageID.make("msg_supervisor"),
    sessionID,
    role: "user",
    agent: "build",
    agentID: "general-1",
    time: { created: 2 },
    model: { providerID: "provider", modelID: "model" },
  },
  parts: [],
}

const session = {
  id: sessionID,
  title: "Export Slice",
  directory: process.cwd(),
  slug: "slice",
  time: { created: 1, updated: 1 },
  version: "test",
}

const layer = Layer.mock(Session.Service, {
  get: (id: SessionID) => Effect.succeed({ ...session, id } as never),
  listGlobal: () => Effect.succeed([]),
  listByIDPrefix: () => Effect.succeed([]),
  messages: (input: { sessionID: SessionID; agentID?: string }) => {
    messageCalls.push(input)
    return Effect.succeed((input.agentID === "*" ? [main, supervisor] : [main]) as never)
  },
} as never)

describe("export CLI supervisor slice", () => {
  it("exports every agent slice", async () => {
    messageCalls = []
    const stdout: string[] = []
    const outSpy = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk))
      return true
    })
    const errSpy = spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      await Effect.runPromise(run({ sessionID: "ses_slice" }).pipe(Effect.provide(layer)))
    } finally {
      outSpy.mockRestore()
      errSpy.mockRestore()
    }

    expect(messageCalls.some((input) => String(input.sessionID) === "ses_slice" && input.agentID === "*")).toBe(true)
    const output = JSON.parse(stdout.join("")) as { messages: { info: { id: string } }[] }
    expect(output.messages.map((message) => message.info.id)).toEqual(["msg_main", "msg_supervisor"])
  })
})
