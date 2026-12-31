import { expect, test } from "bun:test"
import { AppNodes } from "../../src/effect/app-runtime"
import type { LayerNode } from "@opencode-ai/core/effect/layer-node"

type AnyNode = LayerNode.Node<unknown, unknown, any>

// Two node objects for one service build two instances when they have dependencies, or different layers. Each instance
// has its own memory: a checkpoint writer that runs in one is unknown to the other.
test("every service of the app is built once", () => {
  const seen = new Set<AnyNode>()
  const nodes = new Map<string, Set<unknown>>()
  const visit = (node: AnyNode) => {
    if (seen.has(node)) return
    seen.add(node)
    const deps = typeof node.dependencies === "function" ? node.dependencies() : node.dependencies
    if (node.kind === "layer") {
      const identity = deps.length === 0 ? node.implementation : node
      nodes.set(node.name, (nodes.get(node.name) ?? new Set()).add(identity))
    }
    deps.forEach(visit)
  }
  visit(AppNodes as AnyNode)
  expect([...nodes].filter(([, set]) => set.size > 1).map(([name, set]) => `${name} x${set.size}`).sort()).toEqual([])
  expect(nodes.size).toBeGreaterThan(50)
})
