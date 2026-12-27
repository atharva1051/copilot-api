import type { Context } from "hono"

import { copilotHeaders } from "~/lib/api-config"
import { HTTPError } from "~/lib/error"
import { state } from "~/lib/state"

import { fetchCopilot } from "./fetch-copilot"

const FORWARDED_HEADERS = ["anthropic-version", "anthropic-beta"]

const RESPONSE_HEADERS = new Set(["request-id", "retry-after", "x-request-id"])
const RESPONSE_HEADER_PREFIXES = ["anthropic-ratelimit-", "x-ratelimit-"]

const normalizeModelId = (id: string) =>
  id
    .toLowerCase()
    .replace(/-latest$/, "")
    .replace(/-\d{8}$/, "")
    .replaceAll(".", "-")

/**
 * Maps dated IDs and `-latest` aliases that Claude clients send
 * (e.g. `claude-sonnet-4-5-20250929`) to the ID Copilot knows
 * (e.g. `claude-sonnet-4.5`). Unknown IDs are returned unchanged.
 */
export const resolveClaudeModelId = (modelId: string): string => {
  const models = state.models?.data
  if (!models || models.some((model) => model.id === modelId)) return modelId
  const wanted = normalizeModelId(modelId)
  return (
    models.find((model) => normalizeModelId(model.id) === wanted)?.id ?? modelId
  )
}

export const modelSupportsEndpoint = (
  modelId: string | undefined,
  endpoint: string,
) =>
  Boolean(
    modelId
      && state.models?.data
        .find((model) => model.id === modelId)
        ?.supported_endpoints?.includes(endpoint),
  )

export const hasAgentTurn = (items: unknown): boolean => {
  if (!Array.isArray(items)) return false
  return items.some(
    (item: { role?: string; type?: string; content?: unknown }) => {
      if (item.role === "assistant" || item.role === "tool") return true
      if (
        item.type === "function_call_output"
        || item.type === "function_call"
      ) {
        return true
      }
      return (
        Array.isArray(item.content)
        && item.content.some(
          (part: { type?: string }) => part.type === "tool_result",
        )
      )
    },
  )
}

export const forwardToCopilot = async (
  c: Context,
  endpoint: string,
  rawBody: string,
) => {
  const payload = JSON.parse(rawBody) as {
    stream?: boolean
    messages?: unknown
    input?: unknown
  }
  const initiator =
    hasAgentTurn(payload.messages) || hasAgentTurn(payload.input) ?
      "agent"
    : "user"
  const forwarded: Record<string, string> = {}
  for (const name of FORWARDED_HEADERS) {
    const value = c.req.header(name)
    if (value) forwarded[name] = value
  }

  const response = await fetchCopilot(endpoint, () => ({
    method: "POST",
    headers: {
      ...copilotHeaders(state),
      "X-Initiator": initiator,
      ...forwarded,
    },
    body: rawBody,
  }))

  if (!response.ok) {
    throw new HTTPError(`Failed to call Copilot ${endpoint}`, response)
  }

  const contentType = response.headers.get("content-type") ?? "application/json"
  const responseHeaders = new Headers({ "content-type": contentType })
  for (const [name, value] of response.headers) {
    if (
      RESPONSE_HEADERS.has(name)
      || RESPONSE_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      responseHeaders.set(name, value)
    }
  }
  if (payload.stream) {
    responseHeaders.set("cache-control", "no-cache")
    responseHeaders.set("x-accel-buffering", "no")
  }
  return new Response(response.body, {
    status: response.status,
    headers: responseHeaders,
  })
}

export const unsupportedEndpointHint = (
  modelId: string | undefined,
  endpoint: string,
) => {
  const supported = state.models?.data.find(
    (model) => model.id === modelId,
  )?.supported_endpoints
  if (!supported || supported.length === 0 || supported.includes(endpoint)) {
    return undefined
  }
  const usable = supported.filter((item) => !item.startsWith("ws:"))
  return `Model ${modelId} does not support ${endpoint}. Supported endpoints: ${usable.join(", ")}`
}
