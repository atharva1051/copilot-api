import type { Context } from "hono"

import { copilotHeaders } from "~/lib/api-config"
import { awaitApproval } from "~/lib/approval"
import { HTTPError } from "~/lib/error"
import { checkRateLimit } from "~/lib/rate-limit"
import { state } from "~/lib/state"
import { fetchCopilot } from "~/services/copilot/fetch-copilot"
import { modelSupportsEndpoint } from "~/services/copilot/passthrough"

/**
 * Forwards a request body byte for byte (JSON or multipart) to a Copilot
 * endpoint. Used for endpoints the proxy does not translate (images, System One).
 * For JSON bodies the model is checked against `supported_endpoints`.
 */
export const handleRawPassthrough = async (
  c: Context,
  endpoint: string,
  label: string,
) => {
  await checkRateLimit(state)

  const contentType = c.req.header("content-type") ?? "application/json"
  const body = await c.req.arrayBuffer()

  if (contentType.includes("application/json") && state.models) {
    let model: string | undefined
    try {
      model = (JSON.parse(new TextDecoder().decode(body)) as { model?: string })
        .model
    } catch {
      model = undefined
    }
    if (model && !modelSupportsEndpoint(model, endpoint)) {
      return c.json(
        {
          error: {
            message: `Model ${model} does not support the ${label} API (${endpoint})`,
            type: "invalid_request_error",
          },
        },
        400,
      )
    }
  }

  if (state.manualApprove) await awaitApproval()

  const response = await fetchCopilot(endpoint, () => ({
    method: "POST",
    headers: { ...copilotHeaders(state), "content-type": contentType },
    body,
  }))

  if (!response.ok) {
    throw new HTTPError(`Failed to call Copilot ${endpoint}`, response)
  }

  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type":
        response.headers.get("content-type") ?? "application/json",
    },
  })
}
