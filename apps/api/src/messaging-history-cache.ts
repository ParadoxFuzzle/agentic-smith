import type { MessagingInboundMessage } from "@agentic-smith/adapter-kit";

/**
 * A short-lived cache for a platform thread's recent messages. Every ambient message in the
 * same thread asks for the same history and Discord pages are rate-limited, so reuse one
 * answer briefly and share a request between callers that arrive while it is still running.
 */
export function createThreadHistoryCache(
  fetch: (threadId: string, before: string) => Promise<MessagingInboundMessage[]>,
  options: { ttlMs?: number; maxThreads?: number; now?: () => number } = {},
) {
  const ttlMs = options.ttlMs ?? 15_000;
  const maxThreads = options.maxThreads ?? 200;
  const now = options.now ?? Date.now;
  // Insertion order is the recency order: a hit and a fresh load both move to the end.
  const entries = new Map<string, { at: number; messages: MessagingInboundMessage[] }>();
  const pending = new Map<string, Promise<MessagingInboundMessage[]>>();
  return (threadId: string, before: string): Promise<MessagingInboundMessage[]> => {
    const hit = entries.get(threadId);
    if (hit && now() - hit.at < ttlMs) {
      entries.delete(threadId);
      entries.set(threadId, hit);
      return Promise.resolve(hit.messages);
    }
    const inflight = pending.get(threadId);
    if (inflight) return inflight;
    const load = fetch(threadId, before)
      .then((messages) => {
        entries.delete(threadId);
        entries.set(threadId, { at: now(), messages });
        while (entries.size > maxThreads) {
          const oldest = entries.keys().next().value;
          if (oldest === undefined) break;
          entries.delete(oldest);
        }
        return messages;
      })
      .finally(() => pending.delete(threadId));
    pending.set(threadId, load);
    return load;
  };
}
