import { expect, test } from "bun:test"
import path from "path"

const target = path.join(import.meta.dir, "../../src/cli/flush-output.ts")
const count = async (flush: boolean) => {
  const code = `import { flushOutput } from ${JSON.stringify(target)}
process.stdout.write("x".repeat(400000))
${flush ? "await flushOutput()" : ""}
process.exit()`
  const child = Bun.spawn(["sh", "-c", `"$0" -e "$1" | (sleep 0.3; wc -c)`, process.execPath, code], { stdout: "pipe" })
  return Number(await new Response(child.stdout).text())
}

test.skipIf(process.platform === "win32")("everything printed reaches a pipe before the program leaves", async () => {
  expect(await count(false)).toBeLessThan(400000)
  expect(await count(true)).toBe(400000)
})
