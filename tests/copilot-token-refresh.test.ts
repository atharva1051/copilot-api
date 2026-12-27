import { afterEach, beforeEach, expect, test } from "bun:test"

import { state } from "../src/lib/state"
import { isCopilotTokenStale, refreshCopilotToken } from "../src/lib/token"
import { fetchCopilot } from "../src/services/copilot/fetch-copilot"

const TOKEN_PATH = "/copilot_internal/v2/token"
const HOUR_MS = 3_600_000

interface Call {
  url: string
  authorization?: string
}

const originalFetch = globalThis.fetch
let calls: Array<Call> = []
let tokenCounter = 0
let upstreamStatuses: Array<number> = []

const authHeaders = () => ({
  headers: { Authorization: `Bearer ${state.copilotToken}` },
})

const upstreamCalls = () =>
  calls.filter((call) => !call.url.includes(TOKEN_PATH))
const tokenCalls = () => calls.filter((call) => call.url.includes(TOKEN_PATH))

beforeEach(() => {
  calls = []
  tokenCounter = 0
  upstreamStatuses = []
  state.githubToken = "github-token"
  state.vsCodeVersion = "1.0.0"
  state.copilotToken = "old-token"
  state.copilotApiBaseUrl = "https://copilot.example"
  state.copilotTokenExpiresAt = Date.now() + HOUR_MS

  const fakeFetch = async (
    url: string,
    init?: { headers?: Record<string, string> },
  ): Promise<Response> => {
    calls.push({ url, authorization: init?.headers?.Authorization })
    await Promise.resolve()
    if (url.includes(TOKEN_PATH)) {
      tokenCounter += 1
      return Response.json({
        token: `new-token-${tokenCounter}`,
        expires_at: Math.floor((Date.now() + HOUR_MS) / 1000),
        refresh_in: 1500,
        endpoints: { api: "https://copilot.example" },
      })
    }
    return new Response("{}", { status: upstreamStatuses.shift() ?? 200 })
  }
  ;(globalThis as unknown as { fetch: typeof fakeFetch }).fetch = fakeFetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  state.copilotTokenExpiresAt = undefined
})

test("uses the current token while it is still valid", async () => {
  const response = await fetchCopilot("/v1/messages", authHeaders)

  expect(response.status).toBe(200)
  expect(tokenCalls()).toHaveLength(0)
  expect(upstreamCalls()[0].authorization).toBe("Bearer old-token")
})

test("refreshes an expired token before the request (after sleep)", async () => {
  state.copilotTokenExpiresAt = Date.now() - HOUR_MS

  const response = await fetchCopilot("/v1/messages", authHeaders)

  expect(response.status).toBe(200)
  expect(tokenCalls()).toHaveLength(1)
  expect(upstreamCalls()).toHaveLength(1)
  expect(upstreamCalls()[0].authorization).toBe("Bearer new-token-1")
  expect(isCopilotTokenStale()).toBe(false)
})

test("refreshes and retries once when Copilot answers 401", async () => {
  upstreamStatuses = [401]

  const response = await fetchCopilot("/v1/messages", authHeaders)

  expect(response.status).toBe(200)
  expect(tokenCalls()).toHaveLength(1)
  expect(upstreamCalls().map((call) => call.authorization)).toEqual([
    "Bearer old-token",
    "Bearer new-token-1",
  ])
})

test("returns the second 401 instead of retrying forever", async () => {
  upstreamStatuses = [401, 401]

  const response = await fetchCopilot("/v1/messages", authHeaders)

  expect(response.status).toBe(401)
  expect(upstreamCalls()).toHaveLength(2)
  expect(tokenCalls()).toHaveLength(1)
})

test("does not retry on other upstream errors", async () => {
  upstreamStatuses = [500]

  const response = await fetchCopilot("/v1/messages", authHeaders)

  expect(response.status).toBe(500)
  expect(upstreamCalls()).toHaveLength(1)
  expect(tokenCalls()).toHaveLength(0)
})

test("concurrent refreshes share one token request", async () => {
  await Promise.all([refreshCopilotToken(), refreshCopilotToken()])

  expect(tokenCalls()).toHaveLength(1)
  expect(state.copilotToken).toBe("new-token-1")
})

test("treats a token inside the safety margin as stale", () => {
  state.copilotTokenExpiresAt = Date.now() + 30_000
  expect(isCopilotTokenStale()).toBe(true)

  state.copilotTokenExpiresAt = Date.now() + HOUR_MS
  expect(isCopilotTokenStale()).toBe(false)

  state.copilotTokenExpiresAt = undefined
  expect(isCopilotTokenStale()).toBe(false)
})
