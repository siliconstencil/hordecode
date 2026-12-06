import { describe, expect, test } from "bun:test"
import { Parameters as Supervisor } from "../../src/tool/supervisor"
import { ToolJsonSchema } from "../../src/tool/json-schema"

describe("supervisor parameters", () => {
  test("the model-facing schema does not advertise the ignored command option", () => {
    const schema = JSON.stringify(ToolJsonSchema.fromSchema(Supervisor))
    expect(schema).not.toContain('"command"')
  })
})
