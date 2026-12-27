import { copilotHeaders } from "~/lib/api-config"
import { HTTPError } from "~/lib/error"
import { state } from "~/lib/state"

import { fetchCopilot } from "./fetch-copilot"

export const createEmbeddings = async (payload: EmbeddingRequest) => {
  const response = await fetchCopilot("/embeddings", () => ({
    method: "POST",
    headers: copilotHeaders(state),
    body: JSON.stringify({
      ...payload,
      input: Array.isArray(payload.input) ? payload.input : [payload.input],
    }),
  }))

  if (!response.ok) throw new HTTPError("Failed to create embeddings", response)

  return (await response.json()) as EmbeddingResponse
}

export interface EmbeddingRequest {
  input: string | Array<string>
  model: string
}

export interface Embedding {
  object: string
  embedding: Array<number>
  index: number
}

export interface EmbeddingResponse {
  object: string
  data: Array<Embedding>
  model: string
  usage: {
    prompt_tokens: number
    total_tokens: number
  }
}
