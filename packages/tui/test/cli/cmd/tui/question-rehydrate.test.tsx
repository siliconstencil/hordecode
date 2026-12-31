/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { GlobalEvent, QuestionRequest, Session } from "@opencode-ai/sdk/v2"
import { directory } from "../../../fixture/tui-sdk"
import { tmpdir } from "../../../fixture/fixture"
import { json, mount, wait } from "./sync-fixture"

const parentID = "ses_parent"
const childID = "ses_child"
const foreignID = "ses_foreign"

function session(id: string, overrides?: Partial<Session>): Session {
  return {
    id,
    slug: id,
    projectID: "proj_test",
    directory,
    title: id,
    version: "0.1.0",
    time: { created: 1, updated: 2 },
    ...overrides,
  }
}

function request(id: string, sessionID: string, callID = `call_${id}`): QuestionRequest {
  return {
    id,
    sessionID,
    questions: [
      {
        question: `Question ${id}`,
        header: "Q",
        options: [{ label: "A", description: "a" }],
        multiple: false,
      },
    ],
    tool: { messageID: `msg_${id}`, callID },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function handler(input: {
  children?: Session[]
  questions: () => Response | Promise<Response>
  onQuestion?: () => void
  onSession?: () => void
}) {
  return (url: URL) => {
    const id = parentID
    if (url.pathname === "/question") {
      input.onQuestion?.()
      return input.questions()
    }
    if (url.pathname === `/session/${id}`) {
      input.onSession?.()
      return json(session(id))
    }
    if (url.pathname === `/session/${id}/message`) return json([])
    if (url.pathname === `/session/${id}/todo`) return json([])
    if (url.pathname === `/session/${id}/diff`) return json([])
    if (url.pathname === `/session/${id}/task`) return json([])
    if (url.pathname === `/session/${id}/supervisor`) return json([])
    if (url.pathname === `/session/${id}/children`) return json(input.children ?? [])
    if (url.pathname === `/session/${id}/counts`) return json({ turns: 0, steps: 0, createdAt: null })
    return undefined
  }
}

function global(payload: GlobalEvent["payload"]): GlobalEvent {
  return { directory: "/tmp/other", project: "proj_test", payload }
}

test("rehydrates pending questions for the session and its visible children only", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const calls = { question: 0 }
  const { app, sync } = await mount(
    handler({
      children: [session(childID, { parentID })],
      questions: () => {
        calls.question += 1
        return json([request("q_1", parentID), request("q_2", childID), request("q_3", foreignID)])
      },
    }),
    tmp.path,
  )
  try {
    await sync.session.sync(parentID)
    expect(calls.question).toBe(1)
    expect(sync.data.question[parentID]?.map((item) => item.id)).toEqual(["q_1"])
    expect(sync.data.question[childID]?.map((item) => item.id)).toEqual(["q_2"])
    expect(sync.data.question[foreignID]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("reopening a synced session does not duplicate rehydrated questions", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const calls = { question: 0 }
  const { app, sync } = await mount(
    handler({
      questions: () => {
        calls.question += 1
        return json([request("q_1", parentID)])
      },
    }),
    tmp.path,
  )
  try {
    await sync.session.sync(parentID)
    await sync.session.sync(parentID)
    expect(calls.question).toBe(1)
    expect(sync.data.question[parentID]?.map((item) => item.id)).toEqual(["q_1"])
  } finally {
    app.renderer.destroy()
  }
})

test("a question.asked event already in the store deduplicates against the list response", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const { app, emit, sync } = await mount(
    handler({
      questions: () => json([request("q_1", parentID)]),
    }),
    tmp.path,
  )
  try {
    emit(global({ id: "evt_asked", type: "question.asked", properties: request("q_1", parentID) } as any))
    await wait(() => (sync.data.question[parentID]?.length ?? 0) === 1)
    await sync.session.sync(parentID)
    expect(sync.data.question[parentID]?.map((item) => item.id)).toEqual(["q_1"])
  } finally {
    app.renderer.destroy()
  }
})

test("a late list response does not resurrect a question replied while the list was pending", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const pending = deferred<Response>()
  const started = deferred<void>()
  const { app, emit, sync } = await mount(
    handler({
      questions: () => {
        started.resolve()
        return pending.promise
      },
    }),
    tmp.path,
  )
  try {
    const task = sync.session.sync(parentID)
    await started.promise
    emit(global({ id: "evt_replied", type: "question.replied", properties: { sessionID: parentID, requestID: "q_1" } } as any))
    pending.resolve(json([request("q_1", parentID)]))
    await task
    expect(sync.data.question[parentID] ?? []).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("a late list response does not resurrect a question whose tool part completed", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const pending = deferred<Response>()
  const started = deferred<void>()
  const { app, emit, sync } = await mount(
    handler({
      questions: () => {
        started.resolve()
        return pending.promise
      },
    }),
    tmp.path,
  )
  try {
    const task = sync.session.sync(parentID)
    await started.promise
    emit(
      global({
        id: "evt_part",
        type: "message.part.updated",
        properties: {
          sessionID: parentID,
          part: {
            id: "part_1",
            sessionID: parentID,
            messageID: "msg_q_1",
            type: "tool",
            callID: "call_q_1",
            tool: "question",
            state: { status: "completed", input: {}, output: "", title: "", metadata: {}, time: { start: 1, end: 2 } },
          },
        },
      } as any),
    )
    pending.resolve(json([request("q_1", parentID)]))
    await task
    expect(sync.data.question[parentID] ?? []).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("an optimistic dismissal while the list is pending is not undone by the list response", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const pending = deferred<Response>()
  const started = deferred<void>()
  const { app, emit, sync } = await mount(
    handler({
      questions: () => {
        started.resolve()
        return pending.promise
      },
    }),
    tmp.path,
  )
  try {
    emit(global({ id: "evt_asked", type: "question.asked", properties: request("q_1", parentID) } as any))
    await wait(() => (sync.data.question[parentID]?.length ?? 0) === 1)
    const task = sync.session.sync(parentID)
    await started.promise
    sync.removeQuestionOptimistic(parentID, "q_1")
    pending.resolve(json([request("q_1", parentID)]))
    await task
    expect(sync.data.question[parentID] ?? []).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})
