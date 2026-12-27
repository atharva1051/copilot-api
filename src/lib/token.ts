import consola from "consola"
import fs from "node:fs/promises"

import { githubTokenPath } from "~/lib/paths"
import { getCopilotToken } from "~/services/github/get-copilot-token"
import { getDeviceCode } from "~/services/github/get-device-code"
import { getGitHubUser } from "~/services/github/get-user"
import { pollAccessToken } from "~/services/github/poll-access-token"

import { HTTPError } from "./error"
import { state } from "./state"

const readGithubToken = async () => {
  try {
    return (await fs.readFile(githubTokenPath(state.githubHost), "utf8")).trim()
  } catch {
    return ""
  }
}

const writeGithubToken = (token: string) =>
  fs.writeFile(githubTokenPath(state.githubHost), token, { mode: 0o600 })

export const getAccountTypeFromCopilotToken = (
  token: string,
): "individual" | "business" | "enterprise" => {
  const tokenPayload = token.split(":", 1)[0]
  const sku = tokenPayload
    .split(";")
    .find((part) => part.startsWith("sku="))
    ?.slice(4)
    .toLowerCase()

  if (!sku) return "individual"
  if (sku.includes("enterprise")) return "enterprise"
  if (sku.includes("business")) return "business"

  return "individual"
}

/** Refresh this long before the token actually expires. */
const EXPIRY_MARGIN_MS = 60_000

let refreshInFlight: Promise<number> | undefined

/**
 * Fetches a new Copilot token and stores it in the state.
 * Concurrent callers share one upstream request.
 * Resolves to `refresh_in`, the number of seconds until the next refresh.
 */
export const refreshCopilotToken = (): Promise<number> => {
  refreshInFlight ??= (async () => {
    try {
      const { token, expires_at, refresh_in, endpoints } =
        await getCopilotToken()
      state.copilotToken = token
      state.copilotApiBaseUrl = endpoints?.api
      state.copilotTokenExpiresAt =
        expires_at ? expires_at * 1000 : Date.now() + refresh_in * 1000
      consola.debug("Copilot token refreshed")
      if (state.showToken) {
        consola.info("Copilot token:", token)
      }
      return refresh_in
    } finally {
      refreshInFlight = undefined
    }
  })()
  return refreshInFlight
}

export const isCopilotTokenStale = (now: number = Date.now()): boolean =>
  state.copilotTokenExpiresAt !== undefined
  && now >= state.copilotTokenExpiresAt - EXPIRY_MARGIN_MS

/**
 * Refreshes the Copilot token when it is expired or about to expire.
 * The refresh timer does not run while the machine sleeps, so the token can
 * be stale on the first request after wake-up.
 */
export const ensureFreshCopilotToken = async (): Promise<void> => {
  if (isCopilotTokenStale()) {
    consola.info("Copilot token is stale, refreshing before the request")
    await refreshCopilotToken()
  }
}

export const setupCopilotToken = async () => {
  const refreshIn = await refreshCopilotToken()
  const token = state.copilotToken ?? ""

  if (state.accountType === "individual") {
    const detectedAccountType = getAccountTypeFromCopilotToken(token)

    if (detectedAccountType !== "individual") {
      state.accountType = detectedAccountType
      consola.info(
        `Detected ${detectedAccountType} Copilot plan from token; using ${detectedAccountType} API host`,
      )
    }
  }

  consola.debug("GitHub Copilot Token fetched successfully!")

  const refreshInterval = Math.max(refreshIn * 1000 - EXPIRY_MARGIN_MS, 60_000)
  setInterval(() => {
    // A failed refresh (for example no network right after wake-up) must not
    // crash the process: the next request refreshes on demand.
    refreshCopilotToken().catch((error: unknown) => {
      consola.error("Failed to refresh Copilot token:", error)
    })
  }, refreshInterval)
}

interface SetupGitHubTokenOptions {
  force?: boolean
}

export async function setupGitHubToken(
  options?: SetupGitHubTokenOptions,
): Promise<void> {
  try {
    const githubToken = await readGithubToken()

    if (githubToken && !options?.force) {
      state.githubToken = githubToken
      if (state.showToken) {
        consola.info("GitHub token:", githubToken)
      }
      await logUser()

      return
    }

    consola.info("Not logged in, getting new access token")
    const response = await getDeviceCode()
    consola.debug("Device code response:", response)

    consola.info(
      `Please enter the code "${response.user_code}" in ${response.verification_uri}`,
    )

    const token = await pollAccessToken(response)
    await writeGithubToken(token)
    state.githubToken = token

    if (state.showToken) {
      consola.info("GitHub token:", token)
    }
    await logUser()
  } catch (error) {
    if (error instanceof HTTPError) {
      consola.error("Failed to get GitHub token:", await error.response.json())
      throw error
    }

    consola.error("Failed to get GitHub token:", error)
    throw error
  }
}

async function logUser() {
  const user = await getGitHubUser()
  consola.info(`Logged in as ${user.login}`)
}
