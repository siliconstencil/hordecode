import { Database } from "bun:sqlite"
import type { SqlConn } from "./sqlconn"

export function openSqlConn(path: string, options?: { readonly?: boolean }): SqlConn {
  const db = options?.readonly ? new Database(path, { readonly: true }) : new Database(path, { create: true })
  return {
    exec: (statement) => db.exec(statement),
    all: (statement, ...params) => db.query(statement).all(...(params as never[])) as never,
    get: (statement, ...params) => (db.query(statement).get(...(params as never[])) ?? undefined) as never,
    run: (statement, ...params) => db.query(statement).run(...(params as never[])).changes,
    iterate: (statement, ...params) => db.query(statement).iterate(...(params as never[])) as never,
    close: () => db.close(),
  }
}
