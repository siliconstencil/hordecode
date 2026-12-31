/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup, onMount } from "solid-js"
import { TuiConfigProvider } from "../../src/config"
import { ArgsProvider } from "../../src/context/args"
import { ExitProvider } from "../../src/context/exit"
import { KVProvider } from "../../src/context/kv"
import { LanguageProvider } from "../../src/context/language"
import { PermissionProvider } from "../../src/context/permission"
import { ProjectProvider } from "../../src/context/project"
import { RouteProvider } from "../../src/context/route"
import { SDKProvider } from "../../src/context/sdk"
import { SyncProvider, useSync } from "../../src/context/sync"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import {
  UNANSWERED_QUESTION_MAX_BYTES,
  UnansweredQuestionReminder,
  unansweredQuestionReminder,
  type ReminderMessage,
  type ReminderPart,
  type ReminderQuestion,
} from "../../src/routes/session/unanswered-question"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createEventSource, createFetch, directory, json } from "../fixture/tui-sdk"

const colorQuestion = {
  question: "Which color?",
  header: "Color",
  options: [
    { label: "red", description: "Choose red" },
    { label: "blue", description: "Choose blue" },
  ],
  multiple: false,
}

const defaultParts: Record<string, ReminderPart[]> = {
  msg_1: [
    {
      type: "tool",
      tool: "question",
      state: {
        status: "error",
        input: { questions: [colorQuestion] },
        error: "The user dismissed this question",
      },
    },
  ],
}

function reminder(
  input: {
    isRoot?: boolean
    messages?: ReminderMessage[]
    parts?: Record<string, ReminderPart[]>
    pendingQuestions?: ReminderQuestion[]
    busy?: boolean
  } = {},
) {
  const parts = input.parts ?? defaultParts
  return unansweredQuestionReminder({
    isRoot: input.isRoot ?? true,
    messages: input.messages ?? [{ id: "msg_1", role: "assistant" }],
    parts: (id) => parts[id],
    pendingQuestions: input.pendingQuestions,
    busy: input.busy,
  })
}

function runningParts(): Record<string, ReminderPart[]> {
  return {
    msg_1: [
      {
        type: "tool",
        tool: "question",
        callID: "call_q",
        state: {
          status: "running",
          input: { questions: [colorQuestion] },
        },
      },
    ],
  }
}

test("shows the reminder for a dismissed question on the latest assistant message", () => {
  expect(reminder()).toBe("Unanswered question: Which color? (red / blue). Reply in the prompt to answer.")
})

test("shows the reminder for an aborted question", () => {
  expect(
    reminder({
      parts: {
        msg_1: [
          {
            type: "tool",
            tool: "question",
            state: {
              status: "error",
              input: { questions: [colorQuestion] },
              error: "Tool execution aborted",
            },
          },
        ],
      },
    }),
  ).toBe("Unanswered question: Which color? (red / blue). Reply in the prompt to answer.")
})

test("shows the reminder for a running question with no live pending request", () => {
  expect(reminder({ parts: runningParts() })).toBe(
    "Unanswered question: Which color? (red / blue). Reply in the prompt to answer.",
  )
})

test("hides the reminder while the running question request is live", () => {
  expect(
    reminder({
      parts: runningParts(),
      pendingQuestions: [{ tool: { messageID: "msg_1", callID: "call_q" } }],
    }),
  ).toBeUndefined()
})

test("hides the reminder for a running question while the session is busy", () => {
  expect(reminder({ parts: runningParts(), busy: true })).toBeUndefined()
})

test("hides the reminder when the question was answered", () => {
  expect(
    reminder({
      parts: {
        msg_1: [
          {
            type: "tool",
            tool: "question",
            state: {
              status: "completed",
              input: { questions: [colorQuestion] },
              metadata: { answers: [["red"]] },
            },
          },
        ],
      },
    }),
  ).toBeUndefined()
  expect(
    reminder({
      parts: {
        msg_1: [
          {
            type: "tool",
            tool: "question",
            state: {
              status: "error",
              input: { questions: [colorQuestion] },
              metadata: { answers: [["red"]] },
            },
          },
        ],
      },
    }),
  ).toBeUndefined()
})

test("hides the reminder when a newer user message exists", () => {
  expect(
    reminder({
      messages: [
        { id: "msg_1", role: "assistant" },
        { id: "msg_2", role: "user" },
      ],
    }),
  ).toBeUndefined()
})

test("hides the reminder for child sessions", () => {
  expect(reminder({ isRoot: false })).toBeUndefined()
})

test("hides the reminder when the latest assistant message has no errored question part", () => {
  expect(reminder({ parts: { msg_1: [{ type: "text" }] } })).toBeUndefined()
  expect(
    reminder({
      parts: {
        msg_1: [
          {
            type: "tool",
            tool: "bash",
            state: { status: "error", input: { command: "false" } },
          },
        ],
      },
    }),
  ).toBeUndefined()
  expect(
    reminder({
      messages: [
        { id: "msg_1", role: "assistant" },
        { id: "msg_2", role: "assistant" },
      ],
      parts: {
        msg_1: defaultParts.msg_1,
        msg_2: [{ type: "text" }],
      },
    }),
  ).toBeUndefined()
})

test("joins multiple questions and option labels on one line", () => {
  expect(
    reminder({
      parts: {
        msg_1: [
          {
            type: "tool",
            tool: "question",
            state: {
              status: "error",
              input: {
                questions: [
                  { question: "First?", options: [{ label: "A" }, { label: "B" }] },
                  { question: "Second?", options: [] },
                ],
              },
            },
          },
        ],
      },
    }),
  ).toBe("Unanswered question: First? (A / B); Second? Reply in the prompt to answer.")
})

test("caps the reminder at 400 UTF-8 bytes", () => {
  const line = reminder({
    parts: {
      msg_1: [
        {
          type: "tool",
          tool: "question",
          state: {
            status: "error",
            input: {
              questions: [
                {
                  question: "e" + String.fromCodePoint(0xe9).repeat(500) + "?",
                  options: [{ label: "A" }],
                },
              ],
            },
          },
        },
      ],
    },
  })
  expect(line).toBeDefined()
  if (!line) return
  const bytes = new TextEncoder().encode(line)
  expect(bytes.length).toBeLessThanOrEqual(UNANSWERED_QUESTION_MAX_BYTES)
  expect(bytes.length).toBeGreaterThan(UNANSWERED_QUESTION_MAX_BYTES - 8)
  expect(line.startsWith("Unanswered question: ")).toBe(true)
  expect(line.endsWith("Reply in the prompt to answer.")).toBe(true)
  expect(line).toContain("...")
  expect(line.includes("\ufffd")).toBe(false)
  expect(new TextDecoder().decode(bytes)).toBe(line)
})

const rootID = "ses_qremind_root"

function session() {
  return {
    id: rootID,
    slug: rootID,
    projectID: "proj_test",
    directory,
    title: "root",
    version: "0.1.0",
    time: { created: 1, updated: 2 },
  }
}

function errorAssistantPayload() {
  return [
    {
      info: { id: "msg_q", sessionID: rootID, role: "assistant", time: { created: 10, completed: 20 } },
      parts: [
        {
          id: "prt_q",
          sessionID: rootID,
          messageID: "msg_q",
          type: "tool",
          callID: "call_q",
          tool: "question",
          state: {
            status: "error",
            input: { questions: [colorQuestion] },
            error: "The user dismissed this question",
            time: { start: 10, end: 20 },
          },
        },
      ],
    },
  ]
}

function runningAssistantPayload() {
  return [
    {
      info: { id: "msg_q", sessionID: rootID, role: "assistant", time: { created: 10 } },
      parts: [
        {
          id: "prt_q",
          sessionID: rootID,
          messageID: "msg_q",
          type: "tool",
          callID: "call_q",
          tool: "question",
          state: {
            status: "running",
            input: { questions: [colorQuestion] },
            time: { start: 10 },
          },
        },
      ],
    },
  ]
}

function pendingQuestionPayload() {
  return [
    {
      id: "q_live",
      sessionID: rootID,
      questions: [colorQuestion],
      tool: { messageID: "msg_q", callID: "call_q" },
    },
  ]
}

async function wait(fn: () => boolean, timeout = 4000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

async function renderReminder(
  root: string,
  messages: unknown[],
  waitFor?: string,
  options: { questions?: unknown[]; status?: "busy" | "idle" } = {},
) {
  const state = path.join(root, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  const events = createEventSource()
  const calls = createFetch((url) => {
    if (url.pathname === `/session/${rootID}`) return json(session())
    if (url.pathname === `/session/${rootID}/message`) return json(messages)
    if (url.pathname === `/session/${rootID}/todo`) return json([])
    if (url.pathname === `/session/${rootID}/diff`) return json([])
    if (url.pathname === `/session/${rootID}/task`) return json([])
    if (url.pathname === `/session/${rootID}/supervisor`) return json([])
    if (url.pathname === `/session/${rootID}/children`) return json([])
    if (url.pathname === `/session/${rootID}/counts`) return json({ turns: 0, steps: 0, createdAt: null })
    if (url.pathname === "/question") return json(options.questions ?? [])
    return undefined
  }, events)
  let sync: ReturnType<typeof useSync> | undefined

  function Probe() {
    const ctx = useSync()
    sync = ctx
    onMount(() => {
      void ctx.session.sync(rootID)
    })
    return <box />
  }

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({})
    const off = registerOpencodeKeymap(keymap, renderer, config)
    onCleanup(off)

    return (
      <TestTuiContexts directory={directory} paths={{ home: root, state, worktree: root }}>
        <ArgsProvider>
          <KVProvider>
            <SDKProvider url="http://test" directory={directory} fetch={calls.fetch} events={events.source}>
              <PermissionProvider>
                <ProjectProvider>
                  <ExitProvider exit={() => {}}>
                    <SyncProvider>
                      <Probe />
                      <RouteProvider initialRoute={{ type: "session", sessionID: rootID }}>
                        <OpencodeKeymapProvider keymap={keymap}>
                          <TuiConfigProvider config={config}>
                            <LanguageProvider>
                              <ThemeProvider mode="dark">
                                <UnansweredQuestionReminder />
                              </ThemeProvider>
                            </LanguageProvider>
                          </TuiConfigProvider>
                        </OpencodeKeymapProvider>
                      </RouteProvider>
                    </SyncProvider>
                  </ExitProvider>
                </ProjectProvider>
              </PermissionProvider>
            </SDKProvider>
          </KVProvider>
        </ArgsProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { width: 120, height: 10 })
  await wait(() => sync !== undefined)
  await wait(() => sync?.data.message[rootID]?.["main"]?.length === messages.length)

  if (options.status) {
    const payload = {
      directory,
      project: "proj_test",
      payload: { id: "evt_status", type: "session.status", properties: { sessionID: rootID, status: { type: options.status } } },
    } as Parameters<typeof events.emit>[0]
    const end = Date.now() + 2000
    while (Date.now() < end) {
      try {
        events.emit(payload)
        break
      } catch {
        await Bun.sleep(10)
      }
    }
    await wait(() => sync?.data.session_status[rootID]?.type === options.status)
  }

  let frame = ""
  if (waitFor) {
    const start = Date.now()
    while (Date.now() - start < 3000) {
      await app.renderOnce()
      frame = app.captureCharFrame()
      if (frame.includes(waitFor)) break
      await Bun.sleep(10)
    }
  } else {
    for (let i = 0; i < 3; i++) {
      await app.renderOnce()
      await Bun.sleep(10)
    }
    frame = app.captureCharFrame()
  }

  return { frame, destroy: () => app.renderer.destroy() }
}

test("renders the unanswered question reminder for a reopened root session", async () => {
  await using tmp = await tmpdir()
  const result = await renderReminder(tmp.path, errorAssistantPayload(), "Unanswered question: Which color?")
  try {
    expect(result.frame).toContain("Unanswered question: Which color? (red / blue). Reply in the prompt to answer.")
  } finally {
    result.destroy()
  }
})

test("renders the reminder for a running question in a reopened root session", async () => {
  await using tmp = await tmpdir()
  const result = await renderReminder(
    tmp.path,
    runningAssistantPayload(),
    "Unanswered question: Which color?",
  )
  try {
    expect(result.frame).toContain("Unanswered question: Which color? (red / blue). Reply in the prompt to answer.")
  } finally {
    result.destroy()
  }
})

test("does not render the reminder while the running question request is pending", async () => {
  await using tmp = await tmpdir()
  const result = await renderReminder(tmp.path, runningAssistantPayload(), undefined, {
    questions: pendingQuestionPayload(),
  })
  try {
    expect(result.frame).not.toContain("Unanswered question")
  } finally {
    result.destroy()
  }
})

test("does not render the reminder for a running question while the session is busy", async () => {
  await using tmp = await tmpdir()
  const result = await renderReminder(tmp.path, runningAssistantPayload(), undefined, { status: "busy" })
  try {
    expect(result.frame).not.toContain("Unanswered question")
  } finally {
    result.destroy()
  }
})

test("does not render the reminder after a newer user message", async () => {
  await using tmp = await tmpdir()
  const messages = [
    ...errorAssistantPayload(),
    {
      info: { id: "msg_u", sessionID: rootID, role: "user", time: { created: 30 } },
      parts: [{ id: "prt_u", sessionID: rootID, messageID: "msg_u", type: "text", text: "red" }],
    },
  ]
  const result = await renderReminder(tmp.path, messages)
  try {
    expect(result.frame).not.toContain("Unanswered question")
  } finally {
    result.destroy()
  }
})
