import { describe, expect, test } from "bun:test"
import { batch, createMemo, createRoot } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { refreshedSupervisorLists, supervisorRowsBySession } from "../../src/context/supervisor-rows"

type Row = {
  session_id: string
  supervisor_id: string
  mode: string
  agent: string
  status: string
  time_created: number
  time_updated: number
}

const CHILDREN = 120
const row = (n: number, over: Partial<Row> = {}): Row => ({
  session_id: `ses_${n}`,
  supervisor_id: `general-${n}`,
  mode: "subagent",
  agent: "general",
  status: "completed",
  time_created: n,
  time_updated: n,
  ...over,
})
const answer = () => Array.from({ length: CHILDREN }, (_, n) => row(n))

function screen() {
  const [store, setStore] = createStore<{ supervisor: Record<string, Row[]> }>({ supervisor: {} })
  const seen = { runs: 0, visible: 0 }
  createMemo(() => {
    seen.runs++
    const rows = supervisorRowsBySession(store.supervisor)
    seen.visible = answer().filter((child) => rows(child.session_id).some((item) => item.agent === "general")).length
  })
  const refresh = (rows: Row[]) => {
    const lists = refreshedSupervisorLists(unwrap(store.supervisor), "ses_parent", rows)
    batch(() => {
      for (const [key, list] of lists) setStore("supervisor", key, list)
    })
    return lists
  }
  return { store, seen, refresh }
}

describe("supervisor refresh", () => {
  test("a refresh with many subagents makes the readers run once", () =>
    createRoot((dispose) => {
      const { seen, refresh } = screen()
      refresh(answer())
      expect(seen).toEqual({ runs: 2, visible: CHILDREN })
      dispose()
    }))

  test("a refresh that brings nothing new writes nothing", () =>
    createRoot((dispose) => {
      const { seen, refresh } = screen()
      refresh(answer())
      expect(refresh(answer()).size).toBe(0)
      expect(seen.runs).toBe(2)
      dispose()
    }))

  test("one changed row is written to its two lists and the other rows keep their objects", () =>
    createRoot((dispose) => {
      const { store, refresh } = screen()
      refresh(answer())
      const kept = unwrap(store.supervisor)["ses_parent"]![3]
      const rows = answer()
      rows[7] = row(7, { status: "failed", time_updated: 999 })
      expect([...refresh(rows).keys()].sort()).toEqual(["ses_7", "ses_parent"])
      expect(unwrap(store.supervisor)["ses_parent"]![3]).toBe(kept!)
      expect(store.supervisor["ses_7"]!.map((item) => item.status)).toEqual(["failed"])
      dispose()
    }))

  test("the rows are read once, not once per child session", () => {
    let reads = 0
    const rows = answer().map((item) => ({
      ...item,
      get session_id() {
        reads++
        return item.session_id
      },
    }))
    const find = supervisorRowsBySession({ ses_parent: rows })
    for (let n = 0; n < CHILDREN; n++) find(`ses_${n}`)
    expect(reads).toBeLessThanOrEqual(CHILDREN * 4)
  })

  test("a row an event added early gives way to the server's row", () => {
    const early = row(1, { agent: "unknown", time_updated: 5000 })
    const lists = refreshedSupervisorLists({ ses_1: [early] }, "ses_parent", [row(1)])
    expect(lists.get("ses_1")!.map((item) => item.agent)).toEqual(["general"])
  })
})
