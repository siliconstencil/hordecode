// `--trust` status lines are diagnostics: stdout of `run --format json` stays one JSON event per line.
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { cliIt } from "../../lib/cli-process"

describe("opencode run --trust --format json", () => {
  cliIt.concurrent(
    "keeps stdout pure JSON on the first and on an already trusted run",
    ({ llm, opencode, home }) =>
      Effect.gen(function* () {
        // The home directory itself cannot be trusted, so the project is a subdirectory of the isolated home.
        const project = path.join(home, "project")
        yield* Effect.promise(() => mkdir(project, { recursive: true }))
        for (const line of ["trusted project ", "project already trusted "]) {
          yield* llm.text("done")
          const result = yield* opencode.run("say hi", { format: "json", extraArgs: ["--trust", "--dir", project] })
          opencode.expectExit(result, 0)
          expect(opencode.parseJsonEvents(result.stdout).length).toBeGreaterThan(0)
          expect(result.stderr).toContain(line)
        }
      }),
    120_000,
  )
})
