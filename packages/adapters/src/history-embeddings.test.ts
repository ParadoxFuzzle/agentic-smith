import { afterEach, describe, expect, it, vi } from "vitest";
import { cosineSimilarity, rerankHistoryByEmbedding } from "./history-embeddings.js";

afterEach(() => vi.unstubAllGlobals());

const model = {
  provider: "openai-compatible",
  id: "nomic-embed-text",
  baseUrl: "http://127.0.0.1:11434/v1",
  apiKey: "test-key",
};

describe("history embedding rerank", () => {
  it("sorts a lexical page by semantic similarity to the query", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        return Response.json({
          data: body.input.map((text) => ({
            embedding: text.includes("cat") ? [1, 0] : [0, 1],
          })),
        });
      }),
    );
    const response = {
      messages: [
        { messageId: "dog", text: "the dog slept" },
        { messageId: "cat", text: "the cat sat" },
      ],
    };
    const reranked = await rerankHistoryByEmbedding(model, ["cat"], response);
    expect(reranked.messages.map((message) => message.messageId)).toEqual(["cat", "dog"]);
    expect(response.messages.map((message) => message.messageId)).toEqual(["dog", "cat"]);
  });

  it("computes cosine similarity and rejects mismatched dimensions", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1])).toBe(0);
  });
});
