// Runtime-agnostic synchronous SQLite connection used by cold storage. The
// concrete implementation is selected by the "#sqlconn" conditional import in
// package.json: bun:sqlite under Bun, node:sqlite under Node/Electron.
// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no cold storage.
export type SqlValue = string | number | bigint | null | Uint8Array

export type SqlConn = {
  exec: (sql: string) => void
  all: <T = Record<string, unknown>>(sql: string, ...params: SqlValue[]) => T[]
  get: <T = Record<string, unknown>>(sql: string, ...params: SqlValue[]) => T | undefined
  run: (sql: string, ...params: SqlValue[]) => number
  iterate: <T = Record<string, unknown>>(sql: string, ...params: SqlValue[]) => Iterable<T>
  close: () => void
}

export { openSqlConn } from "#sqlconn"
