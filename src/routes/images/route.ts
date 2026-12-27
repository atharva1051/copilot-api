import { Hono } from "hono"

import { forwardError } from "~/lib/error"

import { handleRawPassthrough } from "../raw-passthrough"

const imageRoute = (endpoint: string) => {
  const routes = new Hono()
  routes.post("/", async (c) => {
    try {
      return await handleRawPassthrough(c, endpoint, "Images")
    } catch (error) {
      return await forwardError(c, error)
    }
  })
  return routes
}

export const imageGenerationRoutes = imageRoute("/v1/images/generations")
export const imageEditRoutes = imageRoute("/v1/images/edits")
