import { createHash } from "node:crypto";
import type { AdapterContext, ArtifactStore } from "@agentic-smith/adapter-kit";
import { ARTIFACT_NAME_MAX_LENGTH, type Actor } from "@agentic-smith/contracts";
import type { Prisma, PrismaClient } from "@agentic-smith/db";
import { historyMessageText } from "@agentic-smith/db";
import type { ThreadTarget } from "./thread-target.js";

const ARCHIVE_MIME_TYPE = "text/markdown";

type ArchiveMessage = {
  seq: number;
  role: string;
  blocks: Prisma.JsonValue;
  botId: string | null;
  createdAt: Date;
};

/** The file and image names an archived message carried, so the copy still mentions them. */
function attachmentNames(blocks: Prisma.JsonValue): string[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block) => {
    if (!block || typeof block !== "object" || Array.isArray(block)) return [];
    const value = block as { kind?: unknown; name?: unknown };
    return (value.kind === "file" || value.kind === "image") && typeof value.name === "string"
      ? [value.name]
      : [];
  });
}

/** The archived conversation as readable Markdown, summary and attachments included. */
export function conversationArchiveMarkdown(input: {
  title: string;
  archivedAt: Date;
  summary: string | null;
  messages: ReadonlyArray<ArchiveMessage>;
  botNames: ReadonlyMap<string, string>;
}): string {
  const lines = [
    `# ${input.title}`,
    "",
    `Archived ${input.archivedAt.toISOString()}, before starting a fresh conversation.`,
  ];
  if (input.summary?.trim()) {
    lines.push("", "## Summary of earlier messages", "", input.summary.trim());
  }
  lines.push("", "## Transcript");
  for (const message of input.messages) {
    const name =
      message.role === "user"
        ? "You"
        : (message.botId ? input.botNames.get(message.botId) : undefined) ??
          (message.role === "bot" ? "Bot" : message.role);
    lines.push("", `### ${name} · ${message.createdAt.toISOString()}`);
    const text = historyMessageText(message.blocks).trim();
    if (text) lines.push("", text);
    const files = attachmentNames(message.blocks);
    if (files.length) lines.push("", ...files.map((file) => `- Attachment: ${file}`));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Copies the whole conversation into the chat's files as Markdown. Callers archive before
 * clearing: when this throws, nothing was deleted, so the transcript is never lost.
 */
export async function archiveThreadConversation(
  deps: { prisma: PrismaClient; artifacts: ArtifactStore },
  actor: Actor,
  target: ThreadTarget,
): Promise<{ artifactId: string; name: string } | null> {
  const [thread, messages] = await Promise.all([
    deps.prisma.thread.findUniqueOrThrow({
      where: { id: target.threadId },
      select: { historyCompactionSummary: true },
    }),
    deps.prisma.message.findMany({
      where: { threadId: target.threadId },
      orderBy: { seq: "asc" },
      select: { seq: true, role: true, blocks: true, botId: true, createdAt: true },
    }),
  ]);
  if (!messages.length) return null;

  const archivedAt = new Date();
  const botNames =
    target.kind === "bot"
      ? new Map([[target.botId, target.bot.name]])
      : new Map(target.members.map((member) => [member.botId, member.name]));
  const markdown = conversationArchiveMarkdown({
    title:
      target.kind === "bot" ? `${target.bot.name} conversation` : `${target.groupName} conversation`,
    archivedAt,
    summary: thread.historyCompactionSummary,
    messages,
    botNames,
  });
  const bytes = new TextEncoder().encode(markdown);
  const name = `Conversation archive ${archivedAt.toISOString().replace(/[:.]/g, "-")}.md`.slice(
    0,
    ARTIFACT_NAME_MAX_LENGTH,
  );
  const contextBotId = target.kind === "bot" ? target.botId : target.members[0]?.botId;
  const operationId = `thread-archive:${target.threadId}`;
  const context: AdapterContext = {
    operationId,
    traceId: operationId,
    spaceId: actor.spaceId,
    userId: actor.userId,
    ...(contextBotId ? { botId: contextBotId } : {}),
    signal: new AbortController().signal,
  };
  const stored = await deps.artifacts.put({ name, mimeType: ARCHIVE_MIME_TYPE, bytes }, context);
  try {
    const row = await deps.prisma.artifact.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        botId: target.kind === "bot" ? target.botId : null,
        groupId: target.kind === "group" ? target.groupId : null,
        name,
        description: "Conversation archived before starting a fresh one.",
        mimeType: ARCHIVE_MIME_TYPE,
        size: bytes.byteLength,
        hash: createHash("sha256").update(bytes).digest("hex"),
        storageKey: stored.id,
      },
      select: { id: true, name: true },
    });
    return { artifactId: row.id, name: row.name };
  } catch (error) {
    await deps.artifacts.remove(stored.id, context).catch(() => undefined);
    throw error;
  }
}
