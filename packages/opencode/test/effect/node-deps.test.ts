import { expect, test } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { AppNodeBuilderV1 } from "../../src/effect/app-node-builder-v1"
import type { LayerNode } from "@opencode-ai/core/effect/layer-node"
import * as Shared from "../../src/effect/shared-nodes"
import * as SupervisorNodes from "../../src/effect/supervisor-node"

// The layers of the shared packages are cast where they become nodes, so the typecheck cannot name a dependency that is
// not listed. In the app such a layer still builds when an earlier entry of the node list happens to provide it. Built
// alone, only the listed dependencies are there.
type AnyNode = LayerNode.Node<unknown, unknown, any>
const nodes = Object.entries<unknown>({ ...Shared, ...SupervisorNodes }).flatMap(([name, value]) =>
  typeof value === "object" && value !== null && "kind" in value && "dependencies" in value
    ? [[name, value as AnyNode] as const]
    : [],
)

test("the shared nodes are found", () => {
  expect(nodes.map(([name]) => name)).toContain("WorkflowNode")
  expect(nodes.length).toBeGreaterThan(10)
})

for (const [name, node] of nodes) {
  test(`${name} lists every service its layer needs`, async () => {
    const exit = await Effect.runPromiseExit(Effect.scoped(Layer.build(AppNodeBuilderV1.build(node) as Layer.Layer<unknown, unknown>)))
    expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause).split("\n")[0] : "built").toBe("built")
  }, 30_000)
}
