import { describe, expect, test } from "bun:test"
import { commandTouchesMemory } from "@opencode-ai/core/tool/memory-path-guard"

// Hordecode-own; extends the file-tool memory lock to shell.
describe("commandTouchesMemory", () => {
  const root = "/home/u/.local/share/hordecode/memory"
  const home = "/home/u"
  const t = (cmd: string, cwd?: string) => commandTouchesMemory(cmd, cwd, root, home)

  test("ordinary commands do not match", () => {
    expect(t("ls -la && echo hi", "/work")).toBe(false)
    expect(t("cat /home/u/.local/share/hordecode/other/x.md", "/work")).toBe(false)
  })
  test("every spelling and position matches", () => {
    expect(t(`cat >> ${root}/projects/p/MEMORY-x.md <<EOF`)).toBe(true)
    expect(t("echo a >> ~/.local/share/hordecode/memory/projects/p/x.md")).toBe(true)
    expect(t('M="$HOME/.local/share/hordecode/memory/projects/global"; cat >> $M/MEMORY.md')).toBe(true)
    expect(t("cd ${HOME}/.local/share/hordecode/memory && ls")).toBe(true)
    expect(t(`ls ${root}`)).toBe(true)
    expect(t('D=$XDG_DATA_HOME/hordecode/memory; echo x >> $D/a.md')).toBe(true)
  })
  test("a working directory inside the root matches", () => {
    expect(t("echo x >> MEMORY.md", `${root}/projects/p`)).toBe(true)
    expect(t("echo x >> MEMORY.md", "/home/u/.local/share/hordecode/memory-other")).toBe(false)
  })
})
