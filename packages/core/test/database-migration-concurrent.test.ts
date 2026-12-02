import { describe, expect, test } from "bun:test"
import path from "path"
import { tmpdir } from "./fixture/tmpdir"

const fixture = path.join(import.meta.dir, "fixture", "migrate-open.ts")
const N = 4
const ROUNDS = 2

// MRACE: several terminals opening horde at once on one fresh database raced:
// the loser failed at PRAGMA journal_mode = WAL or at a non-idempotent
// migration (ALTER TABLE ... ADD) before the fix. Each child runs the real
// production open chain (storage bootstrap + Database layer migrations).
describe("concurrent first start on one fresh database", () => {
  test(
    `${N} simultaneous opens x ${ROUNDS} fresh files all start`,
    async () => {
      await using tmp = await tmpdir()
      const failures: Array<{ round: number; code: number; stderr: string }> = []

      for (let round = 0; round < ROUNDS; round++) {
        const home = path.join(tmp.path, `home-${round}`)
        const file = path.join(tmp.path, `db-${round}.sqlite`)
        const gate = path.join(tmp.path, `gate-${round}`)
        await Bun.write(path.join(home, ".keep"), "")

        const children = Array.from({ length: N }, (_, i) =>
          Bun.spawn([process.execPath, fixture, file, gate, path.join(tmp.path, `ready-${round}-${i}`)], {
            env: {
              ...process.env,
              TMPDIR: tmp.path,
              HORDECODE_HOME: home,
              HORDECODE_DB: file,
              OPENCODE_DISABLE_FFF: "1",
              HORDECODE_DB_MAINTENANCE: "0",
            },
            stdout: "ignore",
            stderr: "pipe",
          }),
        )

        for (let i = 0; i < N; i++) {
          const ready = path.join(tmp.path, `ready-${round}-${i}`)
          while (!(await Bun.file(ready).exists())) await Bun.sleep(5)
        }
        await Bun.write(gate, "")

        const codes = await Promise.all(children.map((child) => child.exited))
        const stderr = await Promise.all(children.map((child) => new Response(child.stderr).text()))
        codes.forEach((code, i) => {
          if (code !== 0) failures.push({ round, code, stderr: stderr[i].slice(-500) })
        })
      }

      expect(failures).toEqual([])
    },
    120_000,
  )
})
