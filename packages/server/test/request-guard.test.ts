import { describe, expect, test } from "bun:test"
import { RequestGuard } from "../src/request-guard"

const loop = { hostname: "127.0.0.1" }
const json = { host: "127.0.0.1:4096", "content-type": "application/json", "content-length": "2" }

describe("RequestGuard.check", () => {
  test("typeless body is 415", () => {
    expect(RequestGuard.check("POST", { host: "127.0.0.1:4096", "content-length": "5" }, loop)?.status).toBe(415)
    expect(RequestGuard.check("POST", { ...json, "content-type": "text/plain" }, loop)?.status).toBe(415)
  })
  test("json body and bodyless POST pass", () => {
    expect(RequestGuard.check("POST", json, loop)).toBeUndefined()
    expect(RequestGuard.check("POST", { ...json, "content-type": "application/json; charset=utf-8" }, loop)).toBeUndefined()
    expect(RequestGuard.check("DELETE", { host: "localhost:4096" }, loop)).toBeUndefined()
  })
  test("evil origin is 403 on mutation, GET passes origin check", () => {
    expect(RequestGuard.check("POST", { ...json, origin: "https://evil.example" }, loop)?.status).toBe(403)
    expect(RequestGuard.check("POST", { ...json, origin: "null" }, loop)?.status).toBe(403)
    expect(RequestGuard.check("GET", { host: "127.0.0.1:1", origin: "https://evil.example" }, loop)).toBeUndefined()
  })
  test("allowed origins pass", () => {
    for (const origin of ["http://localhost:3000", "oc://renderer", "http://127.0.0.1:4096"])
      expect(RequestGuard.check("POST", { ...json, origin }, loop)).toBeUndefined()
    expect(RequestGuard.check("POST", { ...json, origin: "https://app.example" }, { ...loop, cors: ["https://app.example"] })).toBeUndefined()
  })
  test("host allowlist on loopback bind (DNS rebinding)", () => {
    const evil = { host: "evil.example:4096", origin: "http://evil.example:4096" }
    expect(RequestGuard.check("GET", evil, loop)?.status).toBe(403)
    expect(RequestGuard.check("POST", { ...json, ...evil }, loop)?.status).toBe(403)
    expect(RequestGuard.check("GET", {}, loop)?.status).toBe(403)
    for (const host of ["localhost:1", "LOCALHOST", "127.0.0.1", "[::1]:4096"])
      expect(RequestGuard.check("GET", { host }, loop)).toBeUndefined()
    expect(RequestGuard.check("GET", { host: "[::1]:9" }, { hostname: "::1" })).toBeUndefined()
  })
  test("non-loopback bind skips host check", () => {
    expect(RequestGuard.check("GET", { host: "box.lan:4096" }, { hostname: "0.0.0.0" })).toBeUndefined()
    expect(RequestGuard.check("GET", { host: "evil" }, undefined)).toBeUndefined()
  })
})

describe("RequestGuard hosts (reverse proxy)", () => {
  const proxied = { hostname: "127.0.0.1", hosts: ["App.example"] }
  const post = {
    host: "app.example",
    origin: "https://app.example",
    "content-type": "application/json",
    "content-length": "2",
  }
  test("a listed name passes a GET and a browser POST, with or without a port", () => {
    expect(RequestGuard.check("GET", { host: "app.example:8443" }, proxied)).toBeUndefined()
    expect(RequestGuard.check("POST", post, proxied)).toBeUndefined()
  })
  test("unlisted and look-alike names stay refused, and the Origin check still applies", () => {
    for (const host of ["evil.example", "app.example.evil.example", "sub.app.example"])
      expect(RequestGuard.check("GET", { host }, proxied)?.status).toBe(403)
    expect(RequestGuard.check("POST", { ...post, origin: "https://evil.example" }, proxied)?.status).toBe(403)
  })
})
