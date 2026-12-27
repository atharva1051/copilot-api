import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"

import consola from "consola"

export class HTTPError extends Error {
  response: Response

  constructor(message: string, response: Response) {
    super(message)
    this.response = response
  }
}

export const anthropicErrorType = (status: number) => {
  switch (status) {
    case 400:
    case 413:
    case 422: {
      return "invalid_request_error"
    }
    case 404: {
      return "not_found_error"
    }
    case 401: {
      return "authentication_error"
    }
    case 403: {
      return "permission_error"
    }
    case 429: {
      return "rate_limit_error"
    }
    case 529: {
      return "overloaded_error"
    }
    default: {
      return "api_error"
    }
  }
}

const extractMessage = (body: unknown, fallback: string): string => {
  if (typeof body === "string") return body || fallback
  if (body && typeof body === "object") {
    const record = body as { message?: unknown; error?: unknown }
    if (typeof record.message === "string") return record.message
    if (typeof record.error === "string") return record.error
    if (record.error && typeof record.error === "object") {
      const nested = (record.error as { message?: unknown }).message
      if (typeof nested === "string") return nested
    }
  }
  return fallback
}

/**
 * Error body in Anthropic's shape. `error.message` is also what OpenAI-style
 * clients read, so the same body serves both API families.
 */
export const anthropicError = (status: number, message: string) => ({
  type: "error" as const,
  error: { type: anthropicErrorType(status), message },
})

export async function forwardError(c: Context, error: unknown) {
  consola.error("Error occurred:", error)

  if (error instanceof HTTPError) {
    const errorText = await error.response.text()
    let errorJson: unknown
    try {
      errorJson = JSON.parse(errorText)
    } catch {
      errorJson = errorText
    }
    consola.error("HTTP error:", errorJson)
    const status = error.response.status
    const retryAfter = error.response.headers.get("retry-after")
    if (retryAfter) c.header("retry-after", retryAfter)
    else if (status === 429) c.header("retry-after", "1")
    return c.json(
      anthropicError(status, extractMessage(errorJson, error.message)),
      status as ContentfulStatusCode,
    )
  }

  return c.json(anthropicError(500, (error as Error).message), 500)
}
