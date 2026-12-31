import { expect, test } from "bun:test"
import { ContentHeaders } from "../src/content-headers"

test("html file bytes are a text/plain attachment with nosniff and sandbox CSP", () => {
  const headers = ContentHeaders.download({ path: "dir/x.html", mime: "text/html" })
  expect(headers["content-type"]).toBe("text/plain; charset=utf-8")
  expect(headers["content-disposition"]).toBe(`attachment; filename="x.html"; filename*=UTF-8''x.html`)
  expect(headers["x-content-type-options"]).toBe("nosniff")
  expect(headers["content-security-policy"]).toContain("sandbox")
  expect(ContentHeaders.download({ path: "a.svg", mime: "image/svg+xml" })["content-type"]).toBe("text/plain; charset=utf-8")
  expect(ContentHeaders.download({ path: "a.png", mime: "image/png" })["content-type"]).toBe("image/png")
})
