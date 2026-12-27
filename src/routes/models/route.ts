import consola from "consola"
import { Hono } from "hono"

import { forwardError } from "~/lib/error"
import { state } from "~/lib/state"
import { cacheModels } from "~/lib/utils"

const MODELS_TTL_MS = 10 * 60 * 1000
let lastRefresh = Date.now()

export const modelRoutes = new Hono()

modelRoutes.get("/", async (c) => {
  try {
    if (!state.models) {
      // This should be handled by startup logic, but as a fallback.
      await cacheModels()
      lastRefresh = Date.now()
    } else if (Date.now() - lastRefresh > MODELS_TTL_MS) {
      // Pick up new models without a restart; keep the old list on failure.
      lastRefresh = Date.now()
      await cacheModels().catch((error: unknown) => {
        consola.warn("Model list refresh failed:", error)
      })
    }

    // Anthropic clients (they send `anthropic-version`) only see models that
    // work via /v1/messages. Everyone else, or ?all=true, gets the full list.
    const anthropicClient =
      Boolean(c.req.header("anthropic-version"))
      || c.req.query("provider") === "anthropic"
    const showAll = c.req.query("all") === "true" || !anthropicClient
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "", 10) || 1000, 1),
      1000,
    )
    const afterId = c.req.query("after_id")
    const visible = (state.models?.data ?? []).filter(
      (model) => showAll || model.supported_endpoints?.includes("/v1/messages"),
    )
    const start =
      afterId ? visible.findIndex((model) => model.id === afterId) + 1 : 0
    const page = visible.slice(start, start + limit)

    const models = page.map((model) => ({
      id: model.id,
      object: "model",
      type: "model",
      created: 0, // No date available from source
      created_at: new Date(0).toISOString(), // No date available from source
      owned_by: model.vendor,
      display_name: model.name,
      supported_endpoints: model.supported_endpoints,
      capability_type: model.capabilities.type,
      capabilities: model.capabilities,
    }))

    return c.json({
      object: "list",
      data: models,
      has_more: start + limit < visible.length,
      first_id: models.at(0)?.id ?? null,
      last_id: models.at(-1)?.id ?? null,
    })
  } catch (error) {
    return await forwardError(c, error)
  }
})
