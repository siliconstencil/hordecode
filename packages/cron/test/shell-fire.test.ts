import { expect, test } from "bun:test"
import { approveShell, shellFire } from "../src/shell-approval"

test("a job whose command is not approved is told once, then its fires are silent until it is approved", () => {
  expect(shellFire("job1", "date >> a.log")).toBe("tell")
  expect(shellFire("job1", "date >> a.log")).toBe("skip")
  expect(shellFire("job2", "date >> a.log")).toBe("tell")
  expect(shellFire("job1", "date >> b.log")).toBe("tell")
  approveShell("date >> a.log")
  expect(shellFire("job1", "date >> a.log")).toBe("run")
})
