import { describe, expect, test } from "bun:test"
import { downloadTargets } from "../../src/tool/shell-download"

const targets = (line: string) => {
  const words = line.split(" ")
  return downloadTargets(words[0], words)
}

describe("downloadTargets", () => {
  test.each([
    ["curl -o /x/a http://h", ["/x/a"]],
    ["curl -sSLo /x/a http://h", ["/x/a"]],
    ["curl -o/x/a http://h", ["/x/a"]],
    ["curl --output=/x/a http://h", ["/x/a"]],
    ['curl --output "/x/a" http://h', ['"/x/a"']],
    ["curl --output-dir /x -O http://h/a", ["/x"]],
    ["curl -o /x/a http://h -o /x/b http://i", ["/x/a", "/x/b"]],
    ["curl -c /x/jar http://h", ["/x/jar"]],
    ["wget -qO /x/a http://h", ["/x/a"]],
    ["wget -P /x http://h", ["/x"]],
    ["wget -nv --directory-prefix=/x http://h", ["/x"]],
  ])("%s", (line, expected) => expect(targets(line)).toEqual(expected))

  test.each([
    "curl http://h",
    "curl -o - http://h",
    "curl -s -o /dev/null -w %{http_code} http://h",
    "curl -H -o http://h",
    "curl -XPOST -d /x/a http://h",
    "wget -qO- http://h",
    "wget -nc http://h",
    "echo -o /x/a",
  ])("writes no path: %s", (line) => expect(targets(line)).toEqual([]))
})
