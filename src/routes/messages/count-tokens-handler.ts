import type { Context } from "hono"

import consola from "consola"

import { copilotHeaders } from "~/lib/api-config"
import { state } from "~/lib/state"
import { fetchCopilot } from "~/services/copilot/fetch-copilot"
import { resolveClaudeModelId } from "~/services/copilot/passthrough"

import { type AnthropicMessagesPayload } from "./anthropic-types"

// Rough chars-per-token for JSON-serialised prompts. Deliberately on the high
// side so clients compact a little early rather than overflow the context.
const CHARS_PER_TOKEN = 3.5

const estimateTokens = (payload: AnthropicMessagesPayload) =>
  Math.max(1, Math.ceil(JSON.stringify(payload).length / CHARS_PER_TOKEN))

const countUpstream = async (
  c: Context,
  payload: AnthropicMessagesPayload,
): Promise<number | undefined> => {
  const forwarded: Record<string, string> = {}
  for (const name of ["anthropic-version", "anthropic-beta"]) {
    const value = c.req.header(name)
    if (value) forwarded[name] = value
  }
  const response = await fetchCopilot("/v1/messages/count_tokens", () => ({
    method: "POST",
    headers: { ...copilotHeaders(state), ...forwarded },
    body: JSON.stringify(payload),
  }))
  if (!response.ok) {
    await response.body?.cancel()
    return undefined
  }
  const body = (await response.json()) as { input_tokens?: unknown }
  return typeof body.input_tokens === "number" ? body.input_tokens : undefined
}

/**
 * Token counting for Anthropic messages: asks Copilot first, falls back to a
 * local estimate. Never returns a placeholder count.
 */
export async function handleCountTokens(c: Context) {
  const payload = await c.req.json<AnthropicMessagesPayload>()
  payload.model = resolveClaudeModelId(payload.model)

  try {
    const upstream = await countUpstream(c, payload)
    if (upstream !== undefined) return c.json({ input_tokens: upstream })
  } catch (error) {
    consola.warn("Upstream count_tokens failed:", error)
  }

  const estimate = estimateTokens(payload)
  consola.warn(
    `count_tokens unavailable upstream, using estimate (${estimate}) for ${payload.model}`,
  )
  return c.json({ input_tokens: estimate })
}
