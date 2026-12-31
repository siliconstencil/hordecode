import { afterEach, describe, expect, test } from "bun:test"
import { Context } from "effect"
import { OpenApi } from "effect/unstable/httpapi"
import { PublicApi } from "../../src/server/routes/instance/httpapi/public"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

type Method = "get" | "post" | "put" | "delete" | "patch"
type Operation = { readonly operationId?: string }
type Spec = { readonly paths: Record<string, Partial<Record<Method, Operation>>> }

const context = Context.empty() as Context.Context<unknown>

function request(route: string, directory: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set("x-opencode-directory", directory)
  return HttpApiApp.webHandler().handler(
    new Request(`http://localhost${route}`, { ...init, headers }),
    context,
  )
}

function operation(spec: Spec, method: Method, path: string) {
  return spec.paths[path]?.[method]?.operationId
}

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("exit guard v2 surface", () => {
  test("pins the live V1 routes and V2 reads used by the TUI and app", () => {
    const spec = OpenApi.fromApi(PublicApi) as Spec

    expect(operation(spec, "get", "/session")).toBe("session.list")
    expect(operation(spec, "post", "/session/{sessionID}/message")).toBe("session.prompt")
    expect(operation(spec, "get", "/question")).toBe("question.list")
    expect(operation(spec, "get", "/permission")).toBe("permission.list")

    expect(operation(spec, "get", "/api/location")).toBe("v2.location.get")
    expect(operation(spec, "get", "/api/reference")).toBe("v2.reference.list")
    expect(operation(spec, "post", "/experimental/project/{projectID}/copy")).toBe("v2.projectCopy.create")
    expect(operation(spec, "delete", "/experimental/project/{projectID}/copy")).toBe("v2.projectCopy.remove")
    expect(operation(spec, "post", "/experimental/project/{projectID}/copy/refresh")).toBe("v2.projectCopy.refresh")
  })

  test("serves live V1 session, question and permission reads", async () => {
    await using tmp = await tmpdir({ git: true })

    for (const route of ["/session", "/question", "/permission"]) {
      const response = await request(route, tmp.path)
      expect(response.status).toBe(200)
    }
  })

  test("serves live V2 location and reference reads", async () => {
    await using tmp = await tmpdir({ git: true })

    for (const route of ["/api/location", "/api/reference"]) {
      const response = await request(route, tmp.path)
      expect(response.status).toBe(200)
    }
  })
})
