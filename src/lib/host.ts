import consola from "consola"
import fs from "node:fs/promises"

import { ensurePaths, lastHostPath } from "./paths"
import { state } from "./state"

export const DEFAULT_HOST = "github.com"

export interface ResolvedHost {
  host: string
  kind: "dotcom" | "ghec" | "ghes"
  webUrl: string
  apiUrl: string
  copilotApiUrl?: string
}

export function normalizeHost(input: string): string {
  const host = input
    .trim()
    .replace(/^[a-z][a-z\d+.-]*:\/\//i, "")
    .split(/[/?#]/, 1)[0]
    .toLowerCase()
  if (!host) throw new Error(`Invalid GitHub host: "${input}"`)
  return host
}

export function resolveHost(input: string): ResolvedHost {
  const host = normalizeHost(input)

  if (host === "github.com" || host === "www.github.com") {
    return {
      host: "github.com",
      kind: "dotcom",
      webUrl: "https://github.com",
      apiUrl: "https://api.github.com",
    }
  }

  if (host.endsWith(".ghe.com")) {
    return {
      host,
      kind: "ghec",
      webUrl: `https://${host}`,
      apiUrl: `https://api.${host}`,
      copilotApiUrl: `https://copilot-api.${host}`,
    }
  }

  return {
    host,
    kind: "ghes",
    webUrl: `https://${host}`,
    apiUrl: `https://${host}/api/v3`,
    copilotApiUrl: `https://copilot-api.${host}`,
  }
}

export function applyHost(input?: string): ResolvedHost {
  const resolved = resolveHost(input || process.env.GITHUB_HOST || DEFAULT_HOST)
  state.githubHost = resolved.host
  state.githubBaseUrl = resolved.webUrl
  state.githubApiBaseUrl = resolved.apiUrl
  state.copilotFallbackUrl = resolved.copilotApiUrl
  return resolved
}

async function readLastHost(): Promise<string | undefined> {
  try {
    return (await fs.readFile(lastHostPath(), "utf8")).trim() || undefined
  } catch {
    return undefined
  }
}

async function promptForHost(): Promise<string> {
  const type = await consola.prompt("Select GitHub deployment type", {
    type: "select",
    options: [
      { label: "GitHub.com", value: "github.com", hint: "Public" },
      {
        label: "GitHub Enterprise",
        value: "enterprise",
        hint: "Data residency (*.ghe.com) or self-hosted",
      },
    ],
    cancel: "reject",
  })
  if (type === "github.com") return DEFAULT_HOST

  const url = await consola.prompt(
    "Enter your GitHub Enterprise URL or domain (e.g. company.ghe.com)",
    { type: "text", cancel: "reject" },
  )
  normalizeHost(url)
  return url
}

/**
 * Resolve host from --host, $GITHUB_HOST, last used host, then an
 * interactive prompt (TTY only); falls back to github.com.
 */
export async function setupHost(
  input?: string,
  options: { prompt?: boolean } = {},
): Promise<ResolvedHost> {
  let chosen = input || process.env.GITHUB_HOST
  if (!chosen) {
    chosen = await readLastHost()
    if (!chosen && options.prompt !== false && process.stdin.isTTY) {
      chosen = await promptForHost()
    }
  }
  const resolved = applyHost(chosen)
  if (options.prompt !== false) {
    await ensurePaths()
    await fs.writeFile(lastHostPath(), resolved.host)
  }
  return resolved
}

export const hostArg = {
  host: {
    alias: "h",
    type: "string",
    description:
      "GitHub host: github.com, <name>.ghe.com or a GitHub Enterprise Server host (default: $GITHUB_HOST or github.com)",
  },
} as const

// citty treats `-h` as --help; rewrite `-h <value>` into `--host <value>`
export function rewriteHostFlag(rawArgs: Array<string>): Array<string> {
  return rawArgs.flatMap((arg, i) => {
    if (arg === "-h" && rawArgs[i + 1] && !rawArgs[i + 1].startsWith("-")) {
      return ["--host"]
    }
    if (arg.startsWith("-h=")) return [`--host=${arg.slice(3)}`]
    return [arg]
  })
}
