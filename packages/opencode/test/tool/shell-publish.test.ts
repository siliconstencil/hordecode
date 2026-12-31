import { describe, expect, test } from "bun:test"
import { ShellPublish } from "../../src/tool/shell-publish"

// Token lists only: nothing here is run.
const split = (text: string) => text.split(" ")

describe("isPublish", () => {
  test.each([
    "git push",
    "git -C repo push origin main",
    "sudo git push --tags",
    "CI=1 git push",
    "npm publish",
    "npm --registry x publish --access public",
    "bun publish",
    "yarn npm publish",
    "npm dist-tag add a@1 latest",
    "gh pr create --fill",
    "gh -R a/b release create v1",
    "gh api -X POST repos/a/b/issues",
    "gh api repos/a/b/issues -f title=x",
    "cargo publish",
    "docker push a/b",
    "horde peer send --session ses_x --message hi",
    "horde run -s ses_x hello",
    "/usr/bin/git push",
  ])("asks: %s", (text) => expect(ShellPublish.isPublish(split(text))).toBe(true))

  test.each([
    "git pull",
    "git push --dry-run",
    "git push --help",
    "git log push",
    "git commit -m push",
    "npm publish --dry-run",
    "npm run publish-check",
    "npm dist-tag ls",
    "gh pr list",
    "gh pr view 3",
    "gh api repos/a/b",
    "gh api --method GET repos/a/b",
    "cargo build",
    "docker pull a/b",
    "horde peer list",
    "horde run hello",
    "echo git push",
    "",
  ])("does not ask: %s", (text) => expect(ShellPublish.isPublish(split(text))).toBe(false))
})
