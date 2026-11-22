import { Database } from "bun:sqlite"

const path = process.argv[2]!
const ms = Number(process.argv[3] ?? "6500")
const db = new Database(path)
db.run("PRAGMA busy_timeout = 0")
db.run("BEGIN IMMEDIATE")
db.run("CREATE TABLE IF NOT EXISTS dbx_hold (id text)")
console.log("held")
await Bun.sleep(ms)
db.run("COMMIT")
db.close()
