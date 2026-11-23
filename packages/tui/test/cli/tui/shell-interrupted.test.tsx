import { afterEach, describe, expect, test } from "bun:test"
import { testRender, type JSX } from "@opentui/solid"
import { InlineToolRow, shellCommandLabel } from "../../../src/routes/session"

let testSetup: Awaited<ReturnType<typeof testRender>> | undefined

afterEach(() => {
  testSetup?.renderer.destroy()
  testSetup = undefined
})

function InterruptedShell() {
  const label = shellCommandLabel(undefined, true)
  return (
    <InlineToolRow icon="$" complete={label} pending="Writing command…" failed={true} failure={label}>
      {label}
    </InlineToolRow>
  )
}

async function renderFrame(component: () => JSX.Element) {
  testSetup = await testRender(component, { width: 60, height: 2 })
  await testSetup.renderOnce()
  await testSetup.renderOnce()
  return testSetup
    .captureCharFrame()
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trimEnd()
}

describe("interrupted shell rows", () => {
  test("names the state when no command streamed", () => {
    expect(shellCommandLabel(undefined, true)).toBe("interrupted")
    expect(shellCommandLabel("", true)).toBe("interrupted")
    expect(shellCommandLabel("ls -la", true)).toBe("ls -la")
    expect(shellCommandLabel(undefined, false)).toBe("")
  })

  test("snapshots the interrupted label instead of a bare $ line", async () => {
    const frame = await renderFrame(() => <InterruptedShell />)
    expect(frame).toContain("$ interrupted")
    expect(frame).not.toMatch(/\$\s*$/)
    expect(frame).toMatchSnapshot()
  })
})
