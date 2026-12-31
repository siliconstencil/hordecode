import { DatabaseSync } from "node:sqlite"
import type { SqlConn } from "./sqlconn"

// Parameters cast to `never[]`: node:sqlite versions differ in the exported type
// names for bound values (see archive.node.ts).
export function openSqlConn(path: string, options?: { readonly?: boolean }): SqlConn {
  const db = new DatabaseSync(path, options?.readonly ? { readOnly: true } : {})
  return {
    exec: (statement) => db.exec(statement),
    all: (statement, ...params) => db.prepare(statement).all(...(params as never[])) as never,
    get: (statement, ...params) => (db.prepare(statement).get(...(params as never[])) ?? undefined) as never,
    run: (statement, ...params) => Number(db.prepare(statement).run(...(params as never[])).changes),
    iterate: (statement, ...params) => db.prepare(statement).iterate(...(params as never[])) as never,
    close: () => db.close(),
  }
}
