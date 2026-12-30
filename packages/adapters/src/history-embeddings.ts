import type { AgentRunRequest } from "@agentic-smith/adapter-kit";
import { appliedModelRole } from "@agentic-smith/db";
import type { ExecutorDeps } from "./executor-deps.js";
import { resolveConnectedRunModel } from "./run-model.js";

const EMBEDDING_TIMEOUT_MS = 8_000;

/** The member's embedding purpose, or undefined when they did not set one. */
export async function resolveHistoryEmbeddingModel(
  deps: ExecutorDeps,
  scope: { userId: string; spaceId: string },
): Promise<AgentRunRequest["model"] | undefined> {
  const { primary } = await appliedModelRole(deps.prisma, scope, "embedding");
  if (!primary) return undefined;
  return resolveConnectedRunModel(
    deps,
    scope,
    primary.provider,
    primary.modelId,
    undefined,
    true,
    primary.thinkingLevel,
    primary.credentialId,
  );
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (!left.length || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

function embeddingsUrl(model: AgentRunRequest["model"]): URL {
  const base =
    model.baseUrl ?? (model.provider === "openai" ? "https://api.openai.com/v1" : undefined);
  if (!base) throw new Error("Embedding model has no embeddings endpoint");
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/embeddings`;
  return url;
}

/** OpenAI-compatible embeddings, including servers such as Ollama and vLLM. */
async function embedTexts(
  model: AgentRunRequest["model"],
  texts: readonly string[],
): Promise<number[][]> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...model.headers,
  };
  if (
    model.apiKey &&
    model.apiKey !== "local" &&
    !Object.keys(headers).some((name) => name.toLowerCase() === "authorization")
  )
    headers.authorization = `Bearer ${model.apiKey}`;
  const response = await fetch(embeddingsUrl(model), {
    method: "POST",
    headers,
    body: JSON.stringify({ model: model.id, input: texts }),
    signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Embedding request failed (${response.status})`);
  const body: unknown = await response.json();
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data) || data.length !== texts.length)
    throw new Error("Embedding response did not match the request");
  return data.map((item) => {
    const embedding = (item as { embedding?: unknown })?.embedding;
    if (
      !Array.isArray(embedding) ||
      !embedding.length ||
      !embedding.every((value) => typeof value === "number" && Number.isFinite(value))
    )
      throw new Error("Embedding response contained an invalid vector");
    return embedding;
  });
}

/**
 * Rerank the lexical page by semantic similarity. The full-text index still chooses the
 * candidates, so a failed or slow embedding endpoint never removes search results.
 */
export async function rerankHistoryByEmbedding<T extends { messages: { text: string }[] }>(
  model: AgentRunRequest["model"],
  queries: readonly string[],
  response: T,
): Promise<T> {
  const messages = response.messages;
  if (messages.length < 2) return response;
  const uniqueQueries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))];
  if (!uniqueQueries.length) return response;
  const texts = messages.map((message) => message.text.trim() || " ");
  const [queryVectors, messageVectors] = await Promise.all([
    embedTexts(model, uniqueQueries),
    embedTexts(model, texts),
  ]);
  const scores = messages.map((_, index) =>
    Math.max(...queryVectors.map((query) => cosineSimilarity(query, messageVectors[index] ?? []))),
  );
  const ordered = scores
    .map((score, index) => ({ score, index }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  if (ordered.every((entry, index) => entry.index === index)) return response;
  return { ...response, messages: ordered.map((entry) => messages[entry.index]!) };
}
