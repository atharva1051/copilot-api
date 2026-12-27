import { afterEach, beforeEach, expect, test } from "bun:test"
import { Hono } from "hono"

import { state } from "../src/lib/state"
import { messageRoutes } from "../src/routes/messages/route"
import { modelRoutes } from "../src/routes/models/route"
import { resolveClaudeModelId } from "../src/services/copilot/passthrough"

const originalFetch = globalThis.fetch
let upstream: Array<{ url: string; body: string }> = []
let upstreamResponse: () => Response

const app = new Hono()
app.route("/v1/messages", messageRoutes)
app.route("/v1/models", modelRoutes)

const model = (id: string, endpoints?: Array<string>) =>
  ({
    id,
    name: id,
    vendor: "test",
    supported_endpoints: endpoints,
    capabilities: { type: "chat" },
  }) as never

beforeEach(() => {
  upstream = []
  upstreamResponse = () => Response.json({ type: "message", content: [] })
  state.copilotToken = "token"
  state.copilotApiBaseUrl = "https://copilot.example"
  state.copilotTokenExpiresAt = Date.now() + 3_600_000
  state.manualApprove = false
  state.models = {
    object: "list",
    data: [
      model("claude-sonnet-4.5", ["/v1/messages", "/chat/completions"]),
      model("gemini-2.5-pro", ["/chat/completions"]),
    ],
  } as never
  const fakeFetch = async (url: string, init?: { body?: string }) => {
    await Promise.resolve()
    upstream.push({ url, body: init?.body ?? "" })
    return upstreamResponse()
  }
  ;(globalThis as unknown as { fetch: typeof fakeFetch }).fetch = fakeFetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

const post = (path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

test("resolveClaudeModelId maps dated ids and -latest aliases", () => {
  expect(resolveClaudeModelId("claude-sonnet-4-5-20250929")).toBe(
    "claude-sonnet-4.5",
  )
  expect(resolveClaudeModelId("claude-sonnet-4.5")).toBe("claude-sonnet-4.5")
  expect(resolveClaudeModelId("unknown-model")).toBe("unknown-model")
})

test("native Claude request is forwarded untouched apart from the model id", async () => {
  const body = {
    model: "claude-sonnet-4-5-20250929",
    max_tokens: 10,
    thinking: { type: "enabled", budget_tokens: 1024 },
    messages: [{ role: "user", content: "hi" }],
  }
  const response = await post("/v1/messages", body)
  expect(response.status).toBe(200)
  expect(upstream).toHaveLength(1)
  expect(upstream[0].url).toBe("https://copilot.example/v1/messages")
  expect(JSON.parse(upstream[0].body)).toEqual({
    ...body,
    model: "claude-sonnet-4.5",
  })
})

test("non-Claude model gets an Anthropic-shaped 400 and no upstream call", async () => {
  const response = await post("/v1/messages", {
    model: "gemini-2.5-pro",
    max_tokens: 10,
    messages: [],
  })
  expect(response.status).toBe(400)
  const json = (await response.json()) as {
    type: string
    error: { type: string; message: string }
  }
  expect(json.type).toBe("error")
  expect(json.error.type).toBe("invalid_request_error")
  expect(json.error.message).toContain("/v1/messages")
  expect(upstream).toHaveLength(0)
})

test("upstream errors are reshaped and rate-limit headers kept", async () => {
  upstreamResponse = () =>
    Response.json(
      { error: { message: "slow down" } },
      { status: 429, headers: { "retry-after": "7" } },
    )
  const response = await post("/v1/messages", {
    model: "claude-sonnet-4.5",
    max_tokens: 10,
    messages: [],
  })
  expect(response.status).toBe(429)
  expect(response.headers.get("retry-after")).toBe("7")
  expect(await response.json()).toEqual({
    type: "error",
    error: { type: "rate_limit_error", message: "slow down" },
  })
})

test("native response forwards request-id and rate-limit headers", async () => {
  upstreamResponse = () =>
    Response.json(
      { type: "message" },
      {
        headers: {
          "request-id": "req_1",
          "anthropic-ratelimit-requests-remaining": "9",
          "set-cookie": "secret=1",
        },
      },
    )
  const response = await post("/v1/messages", {
    model: "claude-sonnet-4.5",
    max_tokens: 10,
    messages: [],
  })
  expect(response.headers.get("request-id")).toBe("req_1")
  expect(response.headers.get("anthropic-ratelimit-requests-remaining")).toBe(
    "9",
  )
  expect(response.headers.get("set-cookie")).toBeNull()
})

test("/v1/models hides non-Claude models from Anthropic clients only", async () => {
  const anthropic = (await (
    await app.request("/v1/models", {
      headers: { "anthropic-version": "2023-06-01" },
    })
  ).json()) as { data: Array<{ id: string }>; first_id: string }
  expect(anthropic.data.map((m) => m.id)).toEqual(["claude-sonnet-4.5"])
  expect(anthropic.first_id).toBe("claude-sonnet-4.5")

  const generic = (await (await app.request("/v1/models")).json()) as {
    data: Array<{ id: string }>
    has_more: boolean
  }
  expect(generic.data).toHaveLength(2)
  expect(generic.has_more).toBe(false)

  const paged = (await (
    await app.request("/v1/models?limit=1&after_id=claude-sonnet-4.5")
  ).json()) as { data: Array<{ id: string }>; last_id: string }
  expect(paged.data.map((m) => m.id)).toEqual(["gemini-2.5-pro"])
})

test("count_tokens uses upstream when available", async () => {
  upstreamResponse = () => Response.json({ input_tokens: 42 })
  const response = await post("/v1/messages/count_tokens", {
    model: "claude-sonnet-4.5",
    max_tokens: 10,
    messages: [{ role: "user", content: "hi" }],
  })
  expect(await response.json()).toEqual({ input_tokens: 42 })
  expect(upstream[0].url).toBe(
    "https://copilot.example/v1/messages/count_tokens",
  )
})

test("count_tokens falls back to an estimate, never a placeholder 1", async () => {
  upstreamResponse = () => new Response("nope", { status: 404 })
  const response = await post("/v1/messages/count_tokens", {
    model: "claude-sonnet-4.5",
    max_tokens: 10,
    messages: [{ role: "user", content: "x".repeat(700) }],
  })
  const json = (await response.json()) as { input_tokens: number }
  expect(json.input_tokens).toBeGreaterThan(150)
})
