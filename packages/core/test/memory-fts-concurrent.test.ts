import { describe, expect, test } from "bun:test"
import path from "path"
import { tmpdir } from "./fixture/tmpdir"

const fixture = path.join(import.meta.dir, "fixture", "fts-open.ts")
const N = 8
const ROUNDS = 8

// FTS1: concurrent first starts raced at the memory FTS rebuild. The rebuild ran
// outside the migration Flock, so one process could prepare it while another was
// changing the same schema and die with
// `SQLiteError: vtable constructor failed: memory_fts_idx`.
// Each child runs the real production chain (storage bootstrap, Database
// migrations, Memory FTS init) on one fresh database.
describe("concurrent memory FTS init on one fresh database", () => {
  test(
    `${N} simultaneous memory inits x ${ROUNDS} fresh files all start`,
    async () => {
      await using tmp = await tmpdir()
      const failures: Array<{ round: number; code: number; stderr: string }> = []

      for (let round = 0; round < ROUNDS; round++) {
        const home = path.join(tmp.path, `home-${round}`)
        const file = path.join(tmp.path, `db-${round}.sqlite`)
        const gate = path.join(tmp.path, `gate-${round}`)
        const gate2 = path.join(tmp.path, `gate2-${round}`)
        await Bun.write(path.join(home, ".keep"), "")

        const children = Array.from({ length: N }, (_, i) =>
          Bun.spawn(
            [
              process.execPath,
              fixture,
              file,
              gate,
              gate2,
              path.join(tmp.path, `ready-${round}-${i}`),
              path.join(tmp.path, `dbready-${round}-${i}`),
            ],
            {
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
            },
          ),
        )

        const waitFor = async (prefix: string) => {
          for (let i = 0; i < N; i++) {
            const marker = path.join(tmp.path, `${prefix}-${round}-${i}`)
            while (!(await Bun.file(marker).exists())) await Bun.sleep(5)
          }
        }

        await waitFor("ready")
        await Bun.write(gate, "")
        await waitFor("dbready")
        await Bun.write(gate2, "")

        const codes = await Promise.all(children.map((child) => child.exited))
        const stderr = await Promise.all(children.map((child) => new Response(child.stderr).text()))
        codes.forEach((code, i) => {
          if (code !== 0) failures.push({ round, code, stderr: stderr[i].slice(0, 2000) })
        })
      }

      expect(failures).toEqual([])
    },
    240_000,
  )
})
