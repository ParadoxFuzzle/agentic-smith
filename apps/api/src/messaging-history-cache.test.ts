import type { MessagingInboundMessage } from "@agentic-smith/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { createThreadHistoryCache } from "./messaging-history-cache.js";

const message = (handle: string) =>
  ({ type: "message", handle }) as unknown as MessagingInboundMessage;

describe("createThreadHistoryCache", () => {
  it("reuses one fetch per thread inside the TTL and refetches after it", async () => {
    let now = 1_000;
    const fetch = vi.fn(async () => [message("1")]);
    const history = createThreadHistoryCache(fetch, { ttlMs: 1_000, now: () => now });

    await expect(history("t1", "a")).resolves.toEqual([message("1")]);
    await history("t1", "b");
    expect(fetch).toHaveBeenCalledTimes(1);

    now += 1_001;
    await history("t1", "c");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight request between callers", async () => {
    let release!: (messages: MessagingInboundMessage[]) => void;
    const fetch = vi.fn(
      () =>
        new Promise<MessagingInboundMessage[]>((resolve) => {
          release = resolve;
        }),
    );
    const history = createThreadHistoryCache(fetch);

    const first = history("t1", "a");
    const second = history("t1", "b");
    expect(fetch).toHaveBeenCalledTimes(1);
    release([message("1")]);

    await expect(first).resolves.toEqual([message("1")]);
    await expect(second).resolves.toEqual([message("1")]);
  });

  it("evicts the least recently used thread past its bound", async () => {
    const fetch = vi.fn(async () => [message("1")]);
    const history = createThreadHistoryCache(fetch, { ttlMs: 60_000, maxThreads: 2 });

    await history("t1", "a");
    await history("t2", "a");
    await history("t1", "b");
    await history("t3", "a");
    await history("t2", "b");

    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("does not cache a failed fetch", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error("rate limited")).mockResolvedValue([]);
    const history = createThreadHistoryCache(fetch);

    await expect(history("t1", "a")).rejects.toThrow("rate limited");
    await expect(history("t1", "b")).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
