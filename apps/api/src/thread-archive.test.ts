import type { AdapterContext, ArtifactStore } from "@agentic-smith/adapter-kit";
import type { Actor } from "@agentic-smith/contracts";
import type { PrismaClient } from "@agentic-smith/db";
import { describe, expect, it, vi } from "vitest";
import type { ThreadTarget } from "./thread-target.js";
import { archiveThreadConversation, conversationArchiveMarkdown } from "./thread-archive.js";

const actor = { spaceId: "space-1", userId: "user-1" } as unknown as Actor;

const botTarget = {
  kind: "bot",
  botId: "bot-1",
  threadId: "thread-1",
  bot: { id: "bot-1", name: "Ada" },
} as unknown as ThreadTarget;

function archiveDeps(messages: Array<Record<string, unknown>>, summary: string | null = null) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "artifact-1",
    name: data.name,
  }));
  const put = vi.fn(async (_artifact: unknown, _context: AdapterContext) => ({
    id: "stored-1",
    hash: "hash-1",
  }));
  const remove = vi.fn(async () => undefined);
  const prisma = {
    thread: { findUniqueOrThrow: vi.fn(async () => ({ historyCompactionSummary: summary })) },
    message: { findMany: vi.fn(async () => messages) },
    artifact: { create },
  } as unknown as PrismaClient;
  return {
    deps: { prisma, artifacts: { put, remove } as unknown as ArtifactStore },
    create,
    put,
    remove,
  };
}

describe("conversationArchiveMarkdown", () => {
  it("keeps the summary, message text and attachments", () => {
    const markdown = conversationArchiveMarkdown({
      title: "Ada conversation",
      archivedAt: new Date("2026-11-20T12:00:00.000Z"),
      summary: "Earlier they planned a trip.",
      messages: [
        {
          seq: 1,
          role: "user",
          blocks: [
            { kind: "text", text: "Here is the map." },
            { kind: "file", name: "map.png", artifactId: "a-1" },
          ],
          botId: null,
          createdAt: new Date("2026-11-20T10:00:00.000Z"),
        },
        {
          seq: 2,
          role: "bot",
          blocks: [{ kind: "text", text: "Got it." }],
          botId: "bot-1",
          createdAt: new Date("2026-11-20T10:00:05.000Z"),
        },
      ],
      botNames: new Map([["bot-1", "Ada"]]),
    });
    expect(markdown).toContain("# Ada conversation");
    expect(markdown).toContain("## Summary of earlier messages");
    expect(markdown).toContain("Earlier they planned a trip.");
    expect(markdown).toContain("Here is the map.");
    expect(markdown).toContain("- Attachment: map.png");
    expect(markdown).toContain("### You · 2026-11-20T10:00:00.000Z");
    expect(markdown).toContain("### Ada · 2026-11-20T10:00:05.000Z");
  });
});

describe("archiveThreadConversation", () => {
  it("stores the transcript as a Markdown file owned by the chat", async () => {
    const { deps, create, put, remove } = archiveDeps([
      {
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "hello" }],
        botId: null,
        createdAt: new Date("2026-11-20T10:00:00.000Z"),
      },
    ]);
    await expect(archiveThreadConversation(deps, actor, botTarget)).resolves.toMatchObject({
      name: expect.stringMatching(/\.md$/),
    });
    expect(put).toHaveBeenCalledTimes(1);
    const stored = put.mock.calls[0]![0] as { name: string; mimeType: string; bytes: Uint8Array };
    expect(stored.mimeType).toBe("text/markdown");
    expect(stored.name).toMatch(/^Conversation archive .+\.md$/);
    expect(new TextDecoder().decode(stored.bytes)).toContain("hello");
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        botId: "bot-1",
        groupId: null,
        mimeType: "text/markdown",
        storageKey: "stored-1",
      }),
      select: { id: true, name: true },
    });
    expect(remove).not.toHaveBeenCalled();
  });

  it("removes the stored bytes when the artifact row cannot be written", async () => {
    const { deps, create, remove } = archiveDeps([
      {
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "hello" }],
        botId: null,
        createdAt: new Date("2026-11-20T10:00:00.000Z"),
      },
    ]);
    create.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(archiveThreadConversation(deps, actor, botTarget)).rejects.toThrow(
      "database unavailable",
    );
    expect(remove).toHaveBeenCalledWith("stored-1", expect.anything());
  });

  it("does nothing for an empty conversation", async () => {
    const { deps, put } = archiveDeps([]);
    await expect(archiveThreadConversation(deps, actor, botTarget)).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
  });
});
