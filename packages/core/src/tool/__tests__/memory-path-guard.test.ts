/**
 * memory-path-guard regression tests.
 *
 * Verifies write-boundary sandbox enforcement for system agents:
 * - checkpoint-writer: memory-only
 * - dream/distill: memory + .hordecode config directory
 * - main agent: cannot write checkpoint-writer-reserved paths
 *
 * Fork source: packages/core/src/tool/memory-path-guard.ts
 */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import {
  assertAgentWriteSandbox,
  assertDreamMemoryPath,
  assertMemoryWriteAllowed,
  checkpointWriterToolRefusal,
} from "../memory-path-guard"
import { projectMemoryKey } from "../../session/checkpoint-paths"

const MEMORY_ROOT = "/home/user/.local/share/hordecode/memory"
const WORKTREE = "/home/user/project"
const PROJECT_ID = "proj_abc" as any
const SESSION_ID = "ses_xyz" as any

describe("assertAgentWriteSandbox", () => {
  describe("checkpoint-writer is memory-only", () => {
    test("allows write inside memory root", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${MEMORY_ROOT}/projects/proj/MEMORY.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).not.toThrow()
    })

    test("blocks write outside memory root (source file)", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).toThrow(/may only write under the memory tree/)
    })

    test("blocks write to .hordecode config dir", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/.hordecode/config.json`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).toThrow(/may only write under the memory tree/)
    })

    test("blocks path traversal escape via ..", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${MEMORY_ROOT}/../src/evil.ts`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).toThrow(/may only write under the memory tree/)
    })
  })

  describe("dream and distill have memory + config sandbox", () => {
    test("dream allows write inside memory root", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${MEMORY_ROOT}/projects/proj/MEMORY.md`,
          agentName: "dream",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).not.toThrow()
    })

    test("dream allows write inside .hordecode config dir", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/.hordecode/skill.md`,
          agentName: "dream",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).not.toThrow()
    })

    test("dream blocks write to source files", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "dream",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).toThrow(/may only write under the memory tree or/)
    })

    test("non-git worktree uses the instance directory for .hordecode", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: "/home/u/proj/.hordecode/skills/s/SKILL.md",
          agentName: "distill",
          memoryRoot: MEMORY_ROOT,
          worktree: "/",
          directory: "/home/u/proj",
        }),
      ).not.toThrow()
    })

    test("non-git worktree without an instance directory denies .hordecode", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: "/.hordecode/skills/s/SKILL.md",
          agentName: "distill",
          memoryRoot: MEMORY_ROOT,
          worktree: "/",
        }),
      ).toThrow(/cannot resolve a project directory/)
    })

    test("distill has same sandbox as dream", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "distill",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).toThrow(/may only write under the memory tree or/)
    })
  })

  describe("non-sandboxed agents pass through", () => {
    test("build agent is not sandboxed", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).not.toThrow()
    })

    test("general agent is not sandboxed", () => {
      expect(() =>
        assertAgentWriteSandbox({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "general",
          memoryRoot: MEMORY_ROOT,
          worktree: WORKTREE,
        }),
      ).not.toThrow()
    })
  })
})

describe("assertMemoryWriteAllowed", () => {
  const memoryFile = `${MEMORY_ROOT}/projects/${PROJECT_ID}/MEMORY.md`
  const checkpointFile = `${MEMORY_ROOT}/sessions/${SESSION_ID}/checkpoint.md`
  const notesFile = `${MEMORY_ROOT}/sessions/${SESSION_ID}/notes.md`
  const taskDir = `${MEMORY_ROOT}/sessions/${SESSION_ID}/tasks`

  describe("checkpoint-writer allowlist", () => {
    test("allows projects/<pid>/MEMORY.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: memoryFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("allows sessions/<sid>/checkpoint.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: checkpointFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("allows sessions/<sid>/notes.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: notesFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("allows tasks/<TID>/<file>.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${taskDir}/T42/progress.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("allows checkpoint spillover checkpoint-<topic>.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/sessions/${SESSION_ID}/checkpoint-decisions.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("allows projects/<pid>/MEMORY-<topic>.md spill file", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/projects/${PROJECT_ID}/MEMORY-rules.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("blocks projects/<pid>/pinned.md (v4 name drift)", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/projects/${PROJECT_ID}/pinned.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).toThrow(/not in the checkpoint-writer allowlist/)
    })

    test("blocks tasks/<TID>/.md with invalid task ID", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${taskDir}/not-a-task-id/progress.md`,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).toThrow(/not in the checkpoint-writer allowlist/)
    })
  })

  describe("main agent reserved paths", () => {
    test("main agent can write projects/<pid>/MEMORY.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: memoryFile,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("main agent can write projects/<pid>/MEMORY-<topic>.md spill file", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/projects/${PROJECT_ID}/MEMORY-discovered.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("main agent can write sessions/<sid>/notes.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: notesFile,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("main agent cannot write tasks/<TID> (reserved for checkpoint-writer)", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${taskDir}/T1/progress.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).toThrow(/reserved for the checkpoint-writer subagent/)
    })

    test("subagent bound to TID can write its own tasks/<TID>/*.md", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${taskDir}/T42/progress.md`,
          agentName: "general",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          taskId: "T42",
        }),
      ).not.toThrow()
    })

    test("subagent bound to T1 cannot write tasks/T2", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${taskDir}/T2/progress.md`,
          agentName: "general",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          taskId: "T1",
        }),
      ).toThrow(/reserved for the checkpoint-writer subagent/)
    })
  })

  describe("scope validation", () => {
    test("rejects writes with invalid scope", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/invalid/scope/file.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).toThrow(/scope/)
    })

    test("rejects writes directly under memory root (no scope)", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/file.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).toThrow()
    })

    test("non-memory paths pass through unmodified", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })
  })

  describe("writeEnabled switch", () => {
    test("writeEnabled: false refuses all memory writes regardless of agent or path", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: memoryFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          writeEnabled: false,
        }),
      ).toThrow("Memory WRITING is disabled")
    })

    test("writeEnabled: false refuses non-checkpoint-writer memory writes", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/projects/${PROJECT_ID}/custom.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          writeEnabled: false,
        }),
      ).toThrow("Memory WRITING is disabled")
    })

    test("writeEnabled: true allows memory writes normally", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: memoryFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          writeEnabled: true,
        }),
      ).not.toThrow()
    })

    test("omitted writeEnabled defaults to enabled", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: memoryFile,
          agentName: "checkpoint-writer",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
        }),
      ).not.toThrow()
    })

    test("writeEnabled: false still allows non-memory paths", () => {
      expect(() =>
        assertMemoryWriteAllowed({
          target: `${WORKTREE}/src/index.ts`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID: PROJECT_ID,
          sessionID: SESSION_ID,
          writeEnabled: false,
        }),
      ).not.toThrow()
    })
  })

  describe("non-git project memory hint", () => {
    test("hint names the directory key, not projects/global", () => {
      const directory = "/home/user/work/A"
      const projectID = "global" as any
      const key = projectMemoryKey({ projectID, directory })
      let message = ""
      try {
        assertMemoryWriteAllowed({
          target: `${MEMORY_ROOT}/invalid/scope/file.md`,
          agentName: "build",
          memoryRoot: MEMORY_ROOT,
          projectID,
          directory,
          sessionID: SESSION_ID,
        })
      } catch (error) {
        message = String(error)
      }
      expect(message).toContain(`projects/${key}/MEMORY.md`)
      expect(message).not.toContain("projects/global/MEMORY.md")
    })
  })
})

describe("checkpointWriterToolRefusal", () => {
  test("writer contract tools are permitted", () => {
    // apply_patch is the GPT-5+ file tool (MiMo 0.1.12 checkpoint-writer.txt:154).
    for (const tool of ["read", "write", "edit", "apply_patch", "glob", "grep", "task"]) {
      expect(checkpointWriterToolRefusal("checkpoint-writer", tool)).toBeUndefined()
    }
  })

  test("tools outside the contract are refused with a model-visible message", () => {
    for (const tool of ["bash", "multiedit", "supervisor", "webfetch", "notebook_edit"]) {
      const message = checkpointWriterToolRefusal("checkpoint-writer", tool)
      expect(message).toBeDefined()
      expect(message).toContain(tool)
      expect(message).toContain("read, write, edit, apply_patch, glob, grep, task")
    }
  })

  test("other agents are not affected", () => {
    expect(checkpointWriterToolRefusal("build", "bash")).toBeUndefined()
    expect(checkpointWriterToolRefusal("general", "supervisor")).toBeUndefined()
  })
})

describe("assertAgentWriteSandbox writer descendants", () => {
  test("a task child descended from the writer cannot write outside the memory tree", () => {
    expect(() =>
      assertAgentWriteSandbox({
        target: `${WORKTREE}/src/index.ts`,
        agentName: "general",
        memoryRoot: MEMORY_ROOT,
        worktree: WORKTREE,
        writerDescendant: true,
      }),
    ).toThrow(/may only write under the memory tree/)
  })

  test("a task child descended from the writer may write its own task narrative", () => {
    expect(() =>
      assertAgentWriteSandbox({
        target: `${MEMORY_ROOT}/sessions/ses/tasks/T1/progress.md`,
        agentName: "general",
        memoryRoot: MEMORY_ROOT,
        worktree: WORKTREE,
        writerDescendant: true,
      }),
    ).not.toThrow()
  })

  test("an unrelated task child keeps its normal write boundary", () => {
    expect(() =>
      assertAgentWriteSandbox({
        target: `${WORKTREE}/src/index.ts`,
        agentName: "general",
        memoryRoot: MEMORY_ROOT,
        worktree: WORKTREE,
      }),
    ).not.toThrow()
  })
})

describe("assertDreamMemoryPath", () => {
  const root = mkdtempSync(path.join(tmpdir(), "dry-scope-"))
  const memory = path.join(root, "memory")
  const projectA = path.join(memory, "projects", "proj-a")
  const projectB = path.join(memory, "projects", "proj-b")
  const globalFile = path.join(memory, "global", "MEMORY.md")
  const checkpointA = path.join(memory, "sessions", "ses_a", "checkpoint.md")
  const checkpointB = path.join(memory, "sessions", "ses_b", "checkpoint.md")
  const notesA = path.join(memory, "sessions", "ses_a", "notes.md")
  for (const file of [path.join(projectA, "MEMORY.md"), path.join(projectB, "MEMORY.md"), globalFile, checkpointA, checkpointB, notesA]) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, "memory\n")
  }
  const linkA = path.join(root, "link-a")
  symlinkSync(projectA, linkA)
  const scope = {
    projectKey: "proj-a",
    sessionIDs: ["ses_a"],
    projectDir: projectA,
    globalFile,
    checkpointFiles: [checkpointA],
    notesFiles: [notesA],
  }
  const read = (target: string, agentName = "dream") =>
    assertDreamMemoryPath({ target, agentName, mode: "read", memoryRoot: memory, scope })
  const write = (target: string, agentName = "dream") =>
    assertDreamMemoryPath({ target, agentName, mode: "write", memoryRoot: memory, scope })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  test("reads its own project memory, scoped checkpoint, notes and global memory", () => {
    expect(() => read(path.join(projectA, "MEMORY.md"))).not.toThrow()
    expect(() => read(checkpointA)).not.toThrow()
    expect(() => read(notesA)).not.toThrow()
    expect(() => read(globalFile)).not.toThrow()
  })

  test("cannot read another directory's project memory or checkpoint", () => {
    expect(() => read(path.join(projectB, "MEMORY.md"))).toThrow(/only read the memory files in this run's scope/)
    expect(() => read(checkpointB)).toThrow(/only read the memory files in this run's scope/)
  })

  test("cannot glob another directory's session dir", () => {
    expect(() => read(path.dirname(checkpointB))).toThrow(/only read the memory files in this run's scope/)
    expect(() => read(projectA)).not.toThrow()
  })

  test("writes its own project memory but not another project or a checkpoint", () => {
    expect(() => write(path.join(projectA, "MEMORY.md"))).not.toThrow()
    expect(() => write(path.join(projectA, "memory-topic.md"))).not.toThrow()
    expect(() => write(path.join(projectB, "MEMORY.md"))).toThrow(/only write its project memory/)
    expect(() => write(checkpointA)).toThrow(/only write its project memory/)
    expect(() => write(globalFile)).toThrow(/only write its project memory/)
  })

  test("a symlinked spelling of the run's own project memory is admitted", () => {
    expect(() => read(path.join(linkA, "MEMORY.md"))).not.toThrow()
  })

  test("distill obeys the same scope", () => {
    expect(() => read(path.join(projectB, "MEMORY.md"), "distill")).toThrow(/only read the memory files/)
    expect(() => read(path.join(projectA, "MEMORY.md"), "distill")).not.toThrow()
  })

  test("other agents and reads outside the memory tree are unaffected", () => {
    expect(() => read(path.join(projectB, "MEMORY.md"), "build")).not.toThrow()
    expect(() => read(path.join(root, "worktree", "src", "index.ts"))).not.toThrow()
  })
})
