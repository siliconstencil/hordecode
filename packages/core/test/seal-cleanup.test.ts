import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import fs from "fs"
import path from "path"
import os from "os"
import { sealFile } from "../src/database/seal"

test("a seal that fails half way leaves only the raw file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seal-"))
  try {
    const raw = path.join(dir, "2026-09.db")
    const db = new Database(raw)
    db.run("CREATE TABLE t (a)")
    db.close()
    // The record cannot be put in place: its name is a folder that is not empty.
    const names = async () => {
      await sealFile(raw)
      return fs.readdirSync(dir).find((name) => name.endsWith(".json"))!
    }
    const record = await names()
    for (const name of fs.readdirSync(dir)) if (name !== "2026-09.db") fs.rmSync(path.join(dir, name))
    fs.mkdirSync(path.join(dir, record, "x"), { recursive: true })
    expect(await sealFile(raw).then(() => "sealed", () => "failed")).toBe("failed")
    expect(fs.readdirSync(dir).filter((name) => /seal-tmp|zst\.tmp$/.test(name))).toEqual([])
    expect(fs.existsSync(raw)).toBe(true)
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})
