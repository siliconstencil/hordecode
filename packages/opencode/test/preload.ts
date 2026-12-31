// IMPORTANT: Set env vars BEFORE any imports from src/ directory
// xdg-basedir reads env vars at import time, so we must set these first
import os from "os"
import path from "path"
import fs from "fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { afterAll } from "bun:test"

// Set XDG env vars FIRST, before any src/ imports - must be synchronous before any await
// so that concurrent test file imports (which may start before this top-level await settles) see correct env.
// dir is deterministic from pid, so we can set env before mkdir.
// Fork delta: HORDECODE_TEST_TMP overrides the base (upstream v1.19.5 test/preload.ts:12 uses os.tmpdir()).
const dir = path.join((process.env.HORDECODE_TEST_TMP || os.tmpdir()), "opencode-test-data-" + process.pid)
process.env["XDG_DATA_HOME"] = path.join(dir, "share")
process.env["XDG_CACHE_HOME"] = path.join(dir, "cache")
process.env["XDG_CONFIG_HOME"] = path.join(dir, "config")
process.env["XDG_STATE_HOME"] = path.join(dir, "state")
const _testDbPathEarly = path.join(dir, "test.db")
process.env["OPENCODE_DB"] = _testDbPathEarly
process.env["HORDECODE_DB"] = _testDbPathEarly
process.env["HORDECODE_TEST_DATA"] = dir
await fs.mkdir(dir, { recursive: true })
afterAll(async () => {
  const { AppRuntime } = await import("../src/effect/app-runtime")
  await AppRuntime.dispose()

  const db = process.env.OPENCODE_DB
  if (db) await Promise.all([db, `${db}-wal`, `${db}-shm`].map((file) => fs.rm(file, { force: true }).catch(() => undefined)))

  const { cleanupTmpdirs } = await import("./fixture/fixture")
  await cleanupTmpdirs()
  const { Global } = await import("@opencode-ai/core/global")
  await fs.rmdir(Global.Path.tmp).catch(() => undefined)

  const busy = (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "EBUSY"
  const rm = async (left: number): Promise<void> => {
    Bun.gc(true)
    await sleep(100)
    return fs.rm(dir, { recursive: true, force: true }).catch((error) => {
      if (!busy(error)) throw error
      if (left <= 1 && process.platform !== "win32") throw error
      if (left <= 1) return
      return rm(left - 1)
    })
  }

  // Windows can keep SQLite WAL handles alive until GC finalizers run, so we
  // force GC and retry teardown to avoid flaky EBUSY in test cleanup.
  await rm(30)
})

process.env["XDG_DATA_HOME"] = path.join(dir, "share")
process.env["XDG_CACHE_HOME"] = path.join(dir, "cache")
process.env["XDG_CONFIG_HOME"] = path.join(dir, "config")
process.env["XDG_STATE_HOME"] = path.join(dir, "state")
process.env["OPENCODE_MODELS_PATH"] = path.join(import.meta.dir, "tool", "fixtures", "models-api.json")
process.env["OPENCODE_EXPERIMENTAL_EVENT_SYSTEM"] = "true"
process.env["OPENCODE_EXPERIMENTAL_WORKSPACES"] = "true"

// Set test home directory to isolate tests from user's actual home directory
// This prevents tests from picking up real user configs/skills from ~/.claude/skills
const testHome = path.join(dir, "home")
await fs.mkdir(testHome, { recursive: true })
process.env["OPENCODE_TEST_HOME"] = testHome
// External skill discovery reads ~/.claude and ~/.agents and walks project ancestors,
// so a suite running under a real home tree picked up the user's installed skills.
// Disable it for the suite; skill.test.ts re-enables it explicitly where it is under test.
process.env["HORDECODE_DISABLE_EXTERNAL_SKILLS"] = "1"
// The suite owns this switch; a value exported by the caller's shell must not leak into tests.
delete process.env["HORDECODE_DISABLE_CLAUDE_CODE_SKILLS"]
process.env["HOME"] = testHome

// Set test managed config directory to isolate tests from system managed settings
const testManagedConfigDir = path.join(dir, "managed")
process.env["OPENCODE_TEST_MANAGED_CONFIG_DIR"] = testManagedConfigDir

// Write the cache version file to prevent global/index.ts from clearing the cache
const cacheDir = path.join(dir, "cache", "opencode")
await fs.mkdir(cacheDir, { recursive: true })
await fs.writeFile(path.join(cacheDir, "version"), "14")

// Clear provider and server auth env vars to ensure clean test state
// Fork delta: upstream v1.19.5 test/preload.ts:58 deletes the other provider keys but
// not this pair, so the built-in tier's models stayed enabled by an ambient key.
delete process.env["OPENCODE_API_KEY"]
delete process.env["HORDECODE_API_KEY"]
delete process.env["ANTHROPIC_API_KEY"]
delete process.env["OPENAI_API_KEY"]
delete process.env["GOOGLE_API_KEY"]
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"]
delete process.env["AZURE_OPENAI_API_KEY"]
delete process.env["AWS_ACCESS_KEY_ID"]
delete process.env["AWS_PROFILE"]
delete process.env["AWS_REGION"]
delete process.env["AWS_BEARER_TOKEN_BEDROCK"]
delete process.env["OPENROUTER_API_KEY"]
delete process.env["LLM_GATEWAY_API_KEY"]
delete process.env["GROQ_API_KEY"]
delete process.env["MISTRAL_API_KEY"]
delete process.env["PERPLEXITY_API_KEY"]
delete process.env["TOGETHER_API_KEY"]
delete process.env["XAI_API_KEY"]
delete process.env["DEEPSEEK_API_KEY"]
delete process.env["FIREWORKS_API_KEY"]
delete process.env["CEREBRAS_API_KEY"]
delete process.env["SAMBANOVA_API_KEY"]
delete process.env["OPENCODE_SERVER_PASSWORD"]
delete process.env["OPENCODE_SERVER_USERNAME"]
delete process.env["OPENCODE_EXPERIMENTAL"]
delete process.env["OPENCODE_ENABLE_EXPERIMENTAL_MODELS"]
delete process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]
delete process.env["OTEL_EXPORTER_OTLP_HEADERS"]
delete process.env["OTEL_RESOURCE_ATTRIBUTES"]

// Route both DB worlds to the SAME test file: the Effect Database layer (OPENCODE_DB)
// applies migrations (incl. inbox) there, and the storage layer (HORDECODE_DB) must
// see those tables. ":memory:" alone would split them -- storage/db.ts reads HORDECODE_DB,
// not OPENCODE_DB, so it would fall back to a real file without the inbox table.
const testDbPath = path.join(dir, "test.db")
process.env["OPENCODE_DB"] = testDbPath
process.env["HORDECODE_DB"] = testDbPath
