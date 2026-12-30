import type { KeyObject } from "node:crypto";
import { generateKeyPairSync, sign } from "node:crypto";
import type { MessagingInboundMessage } from "@agentic-smith/adapter-kit";
import { createMockAdapter } from "@chat-adapter/tests";
import { describe, expect, it } from "vitest";
import { ChatSdkMessagingSurface, slashCommandInbound } from "./chat-sdk-surface.js";
import type { MessagingEnvironmentValues } from "./messaging-platforms.js";
import { messagingPlatformsFromEnv } from "./messaging-platforms.js";

const WEBHOOK_URL = "http://localhost/api/v1/messaging/webhook/discord";

/**
 * Discord verifies every interaction post with an Ed25519 signature over the
 * timestamp and raw body, so a test that replays an interaction needs its own
 * key pair and the matching 32-byte public key in hex.
 */
function discordCredentials() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const hex = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
  return {
    publicKeyHex: hex,
    privateKey,
    env: {
      discordBotToken: "discord-bot-token",
      discordPublicKey: hex,
      discordApplicationId: "discord-application-id",
    } satisfies Partial<MessagingEnvironmentValues>,
  };
}

function signedRequest(privateKey: KeyObject, body: string): Request {
  const timestamp = "1700000000";
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": sign(null, Buffer.from(timestamp + body), privateKey).toString("hex"),
      "x-signature-timestamp": timestamp,
    },
    body,
  });
}

const GUILD_ID = "1296907287633330226";
const CHANNEL_ID = "1296907288090644492";
const THREAD_ID = "1573333921544929452";

/**
 * An event as Discord's Gateway forwarder posts it: the bot token in a header
 * instead of an Ed25519 signature. `data.thread` is what the forwarder adds for
 * a message in a thread, and it is how the thread id keeps its fourth segment.
 */
function gatewayRequest(data: Record<string, unknown>): Request {
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-discord-gateway-token": "discord-bot-token",
    },
    body: JSON.stringify({ type: "GATEWAY_MESSAGE_CREATE", timestamp: Date.now(), data }),
  });
}

function gatewayMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "message-1",
    guild_id: GUILD_ID,
    channel_id: CHANNEL_ID,
    content: "just chatting",
    timestamp: new Date().toISOString(),
    author: { id: "user-1", username: "tester", global_name: "Tester", bot: false },
    mentions: [],
    mention_roles: [],
    attachments: [],
    ...overrides,
  };
}

/** Chat hands the message to its handlers without awaiting, so give it a moment. */
async function settle(assert: () => void, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      assert();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe("Discord messaging platform", () => {
  it("mounts only when the token, public key and application id are all present", () => {
    expect(messagingPlatformsFromEnv({}).map((platform) => platform.provider)).not.toContain(
      "discord",
    );
    // Without a public key the adapter would accept unsigned interaction posts.
    expect(
      messagingPlatformsFromEnv({
        discordBotToken: "discord-bot-token",
        discordApplicationId: "discord-application-id",
      }).map((platform) => platform.provider),
    ).not.toContain("discord");

    const [platform] = messagingPlatformsFromEnv(discordCredentials().env);
    expect(platform?.provider).toBe("discord");
    expect(platform?.capabilities).toEqual({
      direct: true,
      groups: true,
      receipt: "typing",
      files: true,
    });
  });

  it("turns a slash command into an inbound message", () => {
    const encode = (thread: { guildId: string; channelId: string; threadId?: string }) =>
      `discord:${thread.guildId}:${thread.channelId}${thread.threadId ? `:${thread.threadId}` : ""}`;
    const user = { userId: "user-1", userName: "tester", fullName: "Tester" };

    const channelCommand = slashCommandInbound(
      "discord",
      {
        command: "ask",
        text: "summarize this",
        user,
        raw: { id: "interaction-1", guild_id: GUILD_ID, channel_id: CHANNEL_ID },
      },
      encode,
    );
    expect(channelCommand).toMatchObject({
      type: "message",
      provider: "discord",
      handle: "interaction-1",
      threadId: `discord:${GUILD_ID}:${CHANNEL_ID}`,
      isDirect: false,
      from: "user-1",
      content: "/ask summarize this",
    });

    // A command run inside a thread keeps the parent and thread segments.
    expect(
      slashCommandInbound(
        "discord",
        {
          command: "ask",
          text: "",
          user,
          raw: {
            id: "interaction-2",
            guild_id: GUILD_ID,
            channel_id: THREAD_ID,
            channel: { id: THREAD_ID, type: 11, parent_id: CHANNEL_ID },
          },
        },
        encode,
      )?.threadId,
    ).toBe(`discord:${GUILD_ID}:${CHANNEL_ID}:${THREAD_ID}`);

    // No guild means a DM, which provisions the sender.
    const dm = slashCommandInbound(
      "discord",
      { command: "ask", text: "hi", user, raw: { id: "interaction-3", channel_id: "dm-1" } },
      encode,
    );
    expect(dm?.isDirect).toBe(true);
    expect(dm?.threadId).toBe("discord:@me:dm-1");
  });

  it("dispatches a slash command through the registered handler to the sink", async () => {
    // The real adapter encodes "discord:<guild>:<channel>"; the mock's stub
    // ignores its argument, so give it the real format to assert against.
    const adapter = createMockAdapter("discord", {
      encodeThreadId: (thread: { guildId: string; channelId: string; threadId?: string }) =>
        `discord:${thread.guildId}:${thread.channelId}${thread.threadId ? `:${thread.threadId}` : ""}`,
    });
    const surface = new ChatSdkMessagingSurface([
      {
        provider: "discord",
        capabilities: { direct: true, groups: true, receipt: "typing", files: true },
        adapter,
      },
    ]);
    const events: MessagingInboundMessage[] = [];
    surface.onInbound(async (event) => {
      if (event.type === "message") events.push(event);
    });
    await surface.initialize();

    // Chat owns the instance; the surface's onSlashCommand handler is what a real
    // adapter reaches after it defers the interaction.
    const internals = surface as unknown as {
      byProvider: Map<string, { chat: { processSlashCommand: (event: unknown) => Promise<void> } }>;
    };
    const mounted = internals.byProvider.get("discord");
    if (!mounted) throw new Error("discord platform did not mount");
    await mounted.chat.processSlashCommand({
      command: "ask",
      text: "hello there",
      user: { userId: "user-1", userName: "tester", fullName: "Tester", isBot: false, isMe: false },
      adapter,
      raw: { id: "interaction-9", guild_id: GUILD_ID, channel_id: CHANNEL_ID },
      channelId: CHANNEL_ID,
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.content).toBe("/ask hello there");
    expect(events[0]?.handle).toBe("interaction-9");
    expect(events[0]?.threadId).toBe(`discord:${GUILD_ID}:${CHANNEL_ID}`);
    expect(events[0]?.isDirect).toBe(false);
  });

  it("answers a thread follow-up that carries no mention", async () => {
    const { env } = discordCredentials();
    const surface = new ChatSdkMessagingSurface(messagingPlatformsFromEnv(env));
    const events: MessagingInboundMessage[] = [];
    surface.onInbound(async (event) => {
      if (event.type === "message") events.push(event);
    });

    const response = await surface.handleWebhook(
      "discord",
      gatewayRequest(
        gatewayMessage({
          id: "message-thread",
          channel_id: THREAD_ID,
          content: "Howdy",
          thread: { id: THREAD_ID, parent_id: CHANNEL_ID },
        }),
      ),
    );

    expect(response?.status).toBe(200);
    await settle(() => expect(events).toHaveLength(1));
    expect(events[0]?.content).toBe("Howdy");
    expect(events[0]?.threadId).toContain(THREAD_ID);
    expect(events[0]?.mentionsBot).toBeUndefined();
  });

  it("answers a plain channel message that names nobody", async () => {
    const { env } = discordCredentials();
    const surface = new ChatSdkMessagingSurface(messagingPlatformsFromEnv(env));
    const events: MessagingInboundMessage[] = [];
    surface.onInbound(async (event) => {
      if (event.type === "message") events.push(event);
    });

    const response = await surface.handleWebhook(
      "discord",
      gatewayRequest(gatewayMessage({ id: "message-channel" })),
    );

    expect(response?.status).toBe(200);
    await settle(() => expect(events).toHaveLength(1));
    expect(events[0]?.content).toBe("just chatting");
    expect(events[0]?.isDirect).toBe(false);
    expect(events[0]?.mentionsBot).toBeUndefined();
  });

  it("answers a channel message that mentions the bot", async () => {
    const { env } = discordCredentials();
    const surface = new ChatSdkMessagingSurface(messagingPlatformsFromEnv(env));
    const events: MessagingInboundMessage[] = [];
    surface.onInbound(async (event) => {
      if (event.type === "message") events.push(event);
    });

    await surface.handleWebhook(
      "discord",
      gatewayRequest(
        gatewayMessage({
          id: "message-mention",
          content: "<@discord-application-id> hello",
          mentions: [{ id: "discord-application-id", username: "Jerith" }],
        }),
      ),
    );

    await settle(() => expect(events).toHaveLength(1));
    expect(events[0]?.mentionsBot).toBe(true);
  });

  it("opens the Gateway socket unless DISCORD_GATEWAY is false", () => {
    const [platform] = messagingPlatformsFromEnv(discordCredentials().env);
    expect(typeof platform?.startGateway).toBe("function");

    const [webhookOnly] = messagingPlatformsFromEnv({
      ...discordCredentials().env,
      discordGateway: false,
    });
    expect(webhookOnly?.startGateway).toBeUndefined();
  });

  it("starts the Gateway on initialize and aborts it on shutdown", async () => {
    const signals: AbortSignal[] = [];
    const surface = new ChatSdkMessagingSurface([
      {
        provider: "discord",
        capabilities: { direct: true, groups: true, receipt: "typing", files: true },
        adapter: createMockAdapter("discord"),
        startGateway: async (signal) => {
          signals.push(signal);
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      },
    ]);

    await surface.initialize();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    await surface.shutdown();
    expect(signals[0]?.aborted).toBe(true);
  });

  it("answers Discord's PING once the interaction signature verifies", async () => {
    const { env, privateKey } = discordCredentials();
    const surface = new ChatSdkMessagingSurface(messagingPlatformsFromEnv(env));
    const response = await surface.handleWebhook(
      "discord",
      signedRequest(privateKey, '{"type":1}'),
    );

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ type: 1 });
  });

  it("rejects an unsigned interaction post", async () => {
    const { env } = discordCredentials();
    const surface = new ChatSdkMessagingSurface(messagingPlatformsFromEnv(env));
    const response = await surface.handleWebhook(
      "discord",
      new Request(WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"type":1}',
      }),
    );

    expect(response?.status).toBe(401);
  });
});
