import { Hono } from "hono"

import { forwardError } from "~/lib/error"

import { handleRawPassthrough } from "../raw-passthrough"

export const systemOneRoutes = new Hono()

systemOneRoutes.post("/", async (c) => {
  try {
    return await handleRawPassthrough(c, "/v1/systemone", "System One")
  } catch (error) {
    return await forwardError(c, error)
  }
})
