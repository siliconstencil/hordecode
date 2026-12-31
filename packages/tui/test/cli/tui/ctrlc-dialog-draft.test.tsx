/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame } from "../../fixture/ctrlc-app"

const permission = { id: "per_draft", sessionID: "dummy", permission: "doom_loop", patterns: ["bash"], metadata: {}, always: ["bash"] }
const question = {
  id: "que_draft",
  sessionID: "dummy",
  questions: [{ question: "Pick one?", header: "Pick", options: [{ label: "A", description: "a" }] }],
}

const typed = { permission: " hello all", question: " hello jk 9" }

for (const kind of ["permission", "question"] as const) {
  test(`busy Ctrl+C on a ${kind} prompt rejects, interrupts and keeps the composer draft and text typed meanwhile`, async () => {
    const app = await mount({ status: { dummy: { type: "busy" } } })
    try {
      await app.waitBusy()
      await app.showDraft("keep this draft")
      expect(app.setup.captureCharFrame()).toContain("keep this draft")

      if (kind === "permission") await app.emitEvent("permission.asked", permission)
      else await app.emitEvent("question.asked", question)
      await waitForFrame(app.setup, app.setup.mockInput, (frame) =>
        kind === "permission" ? frame.includes("Permission required") : frame.includes("Pick one?"),
      )
      expect(app.setup.captureCharFrame()).not.toContain("keep this draft")
      // Typed while the prompt is up, including prompt keys (h/l, j/k, digits) inside words.
      await app.setup.mockInput.typeText(typed[kind])
      await app.setup.renderOnce()

      app.setup.mockInput.pressKey("c", { ctrl: true })
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Interrupted. Press ctrl+c again to exit"))
      expect(app.aborts).toEqual(["dummy"])
      if (kind === "question") await app.emitEvent("question.rejected", { sessionID: "dummy", requestID: question.id })
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes(`keep this draft${typed[kind]}`))
      expect(app.setup.renderer.isDestroyed).toBe(false)
    } finally {
      await app.cleanup()
    }
  })
}
