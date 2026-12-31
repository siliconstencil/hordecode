import { Database as Raw } from "bun:sqlite"

const [file, ms] = process.argv.slice(2) as [string, string]

const db = new Raw(file)
db.run("PRAGMA busy_timeout = 0")
db.run("BEGIN IMMEDIATE")
db.run("UPDATE session SET title = 'held' WHERE id = 'ses'")
console.log("held")
await Bun.sleep(Number(ms))
db.run("COMMIT")
console.log("released")
db.close()
