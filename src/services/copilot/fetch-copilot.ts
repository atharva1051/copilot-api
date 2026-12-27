import consola from "consola"

import { copilotBaseUrl } from "~/lib/api-config"
import { state } from "~/lib/state"
import { ensureFreshCopilotToken, refreshCopilotToken } from "~/lib/token"

/**
 * Calls the Copilot API with a valid token.
 *
 * Refreshes the token first when it is about to expire, and once more when
 * Copilot answers 401 (the token was rejected although it looked valid).
 * `buildInit` is called per attempt so the headers carry the current token.
 */
export const fetchCopilot = async (
  path: string,
  buildInit: () => RequestInit,
): Promise<Response> => {
  await ensureFreshCopilotToken()
  if (!state.copilotToken) throw new Error("Copilot token not found")

  const response = await fetch(`${copilotBaseUrl(state)}${path}`, buildInit())
  if (response.status !== 401) return response

  consola.warn(
    `Copilot answered 401 for ${path}, refreshing token and retrying`,
  )
  await response.body?.cancel()
  await refreshCopilotToken()
  return fetch(`${copilotBaseUrl(state)}${path}`, buildInit())
}
