/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { mount, waitForFrame } from "../../fixture/ctrlc-app"

type App = Awaited<ReturnType<typeof mount>>

async function isHome(app: App) {
  const end = Date.now() + 1000
  while (Date.now() < end) {
    await app.setup.renderOnce()
    if (app.setup.captureCharFrame().includes("Ask anything")) return true
    await Bun.sleep(20)
  }
  return false
}

async function showSuggestion(app: App) {
  await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
  await app.emitStatus({ type: "busy" })
  await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("esc") && frame.includes("interrupt"))
  await app.emitStatus({ type: "idle" })
  await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Fix broken tests"))
}

async function openSessions(app: App) {
  await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
  await app.setup.mockInput.pressKeys(["/", "s", "e", "s", "s", "i", "o", "n", "s", "\r"])
  await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Sessions"))
}

describe("slash command Enter", () => {
  test("/settings and /config open the window that the footer calls settings", async () => {
    for (const word of ["settings", "config"]) {
      const app = await mount({})
      try {
        await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
        await app.setup.mockInput.pressKeys(["/", ...word, "\r"])
        const frame = await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Switch session"))
        expect(frame).not.toContain(`/${word}`)
      } finally {
        await app.cleanup()
      }
    }
  })

  test("runs /new submitted in one tick without a suggestion", async () => {
    const app = await mount({})
    try {
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w", "\r"])
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new submitted in one tick with a visible suggestion", async () => {
    const app = await mount({ predict: "Fix broken tests" })
    try {
      await showSuggestion(app)
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w", "\r"])
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new submitted 50 ms after typing without a suggestion", async () => {
    const app = await mount({})
    try {
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w"])
      await Bun.sleep(50)
      await app.setup.mockInput.pressKey("\r")
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new submitted 50 ms after typing with a visible suggestion", async () => {
    const app = await mount({ predict: "Fix broken tests" })
    try {
      await showSuggestion(app)
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w"])
      await Bun.sleep(50)
      await app.setup.mockInput.pressKey("\r")
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new typed immediately after the Sessions dialog closes", async () => {
    const app = await mount({ predict: "Fix broken tests" })
    try {
      await openSessions(app)
      await app.setup.mockInput.pressKey("\x1b")
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => !frame.includes("Sessions"))
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w", "\r"])
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new with a visible suggestion typed immediately after the Sessions dialog closes", async () => {
    const app = await mount({ predict: "Fix broken tests" })
    try {
      await showSuggestion(app)
      await openSessions(app)
      await app.setup.mockInput.pressKey("\x1b")
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => !frame.includes("Sessions"))
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w"])
      await Bun.sleep(50)
      await app.setup.mockInput.pressKey("\r")
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs /new typed immediately after the Sessions dialog selects a session", async () => {
    const app = await mount({})
    try {
      await openSessions(app)
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Demo session"))
      await app.setup.mockInput.pressKeys(["\r", "/", "n", "e", "w", "\r"])
      expect(await isHome(app)).toBe(true)
    } finally {
      await app.cleanup()
    }
  })

  test("runs an exact local slash command when autocomplete is hidden", async () => {
    const app = await mount({})
    try {
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
      await app.setup.mockInput.pressKeys(["/", "n", "e", "w", " "])
      await Bun.sleep(50)
      await app.setup.mockInput.pressKey("\r")
      await Bun.sleep(100)
      expect(await isHome(app)).toBe(true)
      expect(app.requests).not.toContain("POST /session/dummy/command")
    } finally {
      await app.cleanup()
    }
  })

  test("keeps unknown slash text unchanged", async () => {
    const app = await mount({})
    try {
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
      await app.setup.mockInput.pressKeys(["/", "x", " "])
      await Bun.sleep(50)
      await app.setup.mockInput.pressKey("\r")
      expect(await isHome(app)).toBe(false)
      await Bun.sleep(100)
      expect(app.requests).not.toContain("POST /session/dummy/command")
      expect(app.requests).not.toContain("POST /session/dummy/prompt")
    } finally {
      await app.cleanup()
    }
  })
})
