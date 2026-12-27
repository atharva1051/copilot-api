import type { Context } from "hono"

import consola from "consola"

import { awaitApproval } from "~/lib/approval"
import { checkRateLimit } from "~/lib/rate-limit"
import { state } from "~/lib/state"
import {
  forwardToCopilot,
  modelSupportsEndpoint,
  resolveClaudeModelId,
  unsupportedEndpointHint,
} from "~/services/copilot/passthrough"

import { type AnthropicMessagesPayload } from "./anthropic-types"

export async function handleCompletion(c: Context) {
  await checkRateLimit(state)

  const payload = await c.req.json<AnthropicMessagesPayload>()
  consola.debug("Anthropic request payload:", JSON.stringify(payload))

  const model = resolveClaudeModelId(payload.model)
  if (!modelSupportsEndpoint(model, "/v1/messages")) {
    return c.json(
      {
        type: "error",
        error: {
          type: "invalid_request_error",
          message:
            unsupportedEndpointHint(model, "/v1/messages")
            ?? `Model ${payload.model} is not available via /v1/messages. Pick a Claude model from /v1/models, or use /v1/chat/completions.`,
        },
      },
      400,
    )
  }

  if (state.manualApprove) {
    await awaitApproval()
  }
  return await forwardToCopilot(
    c,
    "/v1/messages",
    JSON.stringify({ ...payload, model }),
  )
}
