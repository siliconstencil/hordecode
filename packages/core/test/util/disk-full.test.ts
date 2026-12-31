import { expect, test } from "bun:test"
import { Cause } from "effect"
import { DiskFull } from "@opencode-ai/core/util/disk-full"

test("a full disk is named through the wrappers of the database layer", () => {
  const error = new Error("Failed query: insert into part", {
    cause: new Error("SqlError", { cause: Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" }) }),
  })
  expect(DiskFull.message(error)).toContain("The disk is full")
  expect(DiskFull.message(Object.assign(new Error("write"), { code: "ENOSPC" }))).toContain("The disk is full")
})

test("a failed migration at the start: the driver's error sits in an Effect cause and a reason", () => {
  const sql = { _tag: "SqlError", message: "Failed to execute statement", reason: { _tag: "UnknownError", cause: new Error("database or disk is full") } }
  expect(DiskFull.message(new Error("Failed query: CREATE TABLE", { cause: Cause.fail(sql) }))).toContain("The disk is full")
})

test("a stored text about a full disk inside another failure is not a full disk", () => {
  const busy = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" })
  expect(DiskFull.message(new Error('Failed query: insert\nparams: "no space left on device ENOSPC database or disk is full"', { cause: busy }))).toBeUndefined()
  expect(DiskFull.message(new Error("upstream provider error: ENOSPC on its volume"))).toBeUndefined()
})

test("other failures, odd values and a cause that points to itself give nothing", () => {
  const loop = new Error("loop")
  loop.cause = loop
  for (const value of [new Error("database is locked"), loop, undefined, null, "text", 1]) expect(DiskFull.message(value)).toBeUndefined()
})
