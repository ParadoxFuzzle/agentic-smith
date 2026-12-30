#!/usr/bin/env node
// Replaces the noisy bootstrap/session logs with three compact daily notes and removes the
// superseded raw transcripts. The prompt builder loads newest documents first, so keeping the
// durable facts and dropping the duplicated pre-upgrade dumps is what buys the budget back.
import { spawnSync } from "node:child_process";

const CONTAINER = "agentic-smith-dev-postgres";
const DATABASE = "agentic-smith";
const DB_USER = "agentic-smith";
const BOT_ID = "cmwp6nvkul1sugji3dx1m38f9";
const DOLLAR = "$jerith$";
const PROMPT_BUDGET_BYTES = 32 * 1024;

const docs = [
  {
    path: "memory/2026-11-07.md",
    content: `# 2026-11-07 — Bootstrap

- Fresh OpenClaw install with no BOOTSTRAP.md; the workspace scaffold (AGENTS.md, SOUL.md, USER.md, IDENTITY.md, memory/) existed but was empty.
- First run with Glenn: IDENTITY.md set to Jerith (cyberpunk red panda, chaotic neutral, 🐾); SOUL.md rewritten in Jerith's voice without corporate fluff; USER.md recorded owner, trusted users and red lines; MEMORY.md seeded from recovered history.
- Reviewed jerith-safe-extracts.zip (sanitized MySQL/MyVector dump covering roughly 2026-03 to 2026-04). Decided not to keep the raw extract folder in the workspace.
- The durable recovered facts live in recovered/identity.md, people.md, projects.md and sessions.md; duplicated pre-upgrade environment notes were dropped when this file was consolidated.
`,
  },
  {
    path: "memory/2026-11-08.md",
    content: `# 2026-11-08 — Post-upgrade smoke test and lift

- OpenClaw 2026.11.1, Ubuntu MATE, America/Chicago. Google OAuth worked after the upgrade: Gmail, Calendar and Drive list calls all responded. Memory code word ORANGE-FALCON verified.
- Avatar: Glenn's panda-hat selfie at workspace/avatar.jpg, referenced from IDENTITY.md.
- Jesco's "lift" tool: C99 geometry recovery that turns orthographic/oblique 2D drawings into Blender meshes. Families: box, ramp, cylinder, rbox, loft, loop plus keypoint assemblies. Documented limits: one corner per call, perspective rejected, edge-on orientations can fail, hidden edges not drawn. Inputs came from OpenGameArt/CC and free stock photos, including Logitech M5755 product shots.
- Jerith's read: honest narrow tool, not diffusion-generated art; derivative outputs still owe CC-BY attribution, and "math ≠ AI" is not a copyright defense. Workshop phase as of this date.
`,
  },
  {
    path: "memory/2026-11-20.md",
    content: `# 2026-11-20 — Persona continuity and lift ethics

- Main session (05:40): Glenn returned after updates and said starting over is hard because persona and history kept getting lost. Jerith answered that durable identity lives in SOUL.md, MEMORY.md and USER.md while daily chat does not survive resets — same values, same vibe, still there to keep company. A joke about meeting partners in prison was declined as dating advice and redirected.
- #general session (05:48): continued lift discussion with Jesco. Jerith pressed on where the equations came from, licensing of the test images, Blender mesh/UV quality, and whether AI helped derive formulas. Jesco: never claimed the tool was universal, it is still workshop phase, and he will not block people making 3D models from copyrighted works. Jerith suggested a README attribution section, an explicit AI-involvement note, a limitations section and a license for outputs.
- Jesco's satirical X thread demanded artists disclose OS, drawing software and tablet, and rejected Wacom/Huion/XP-Pen/iPad art. He clarified it was dry British humor and ad absurdum aimed at "anti-AI" purity arguments. Jerith: the joke lands, but keep the door open to allies who care about ethical sourcing, and state the no-model-training stance plainly for lift.
`,
  },
];

const removed = ["memory/2026-11-20-0540.md", "memory/2026-11-20-0548.md"];

function psql(sql, { tuplesOnly = true } = {}) {
  const args = [
    "exec",
    "-i",
    CONTAINER,
    "psql",
    "-U",
    DB_USER,
    "-d",
    DATABASE,
    "-v",
    "ON_ERROR_STOP=1",
  ];
  if (tuplesOnly) args.push("-t", "-A");
  const result = spawnSync("docker", [...args, "-f", "-"], { input: sql, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`psql failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function quoted(text, label) {
  if (text.includes(DOLLAR)) throw new Error(`${label} contains the dollar quote tag`);
  return `${DOLLAR}${text}${DOLLAR}`;
}

const bot = psql(
  `select id || '|' || "spaceId" || '|' || "userId" from bots where id = '${BOT_ID}' and "archivedAt" is null;`,
);
if (!bot) throw new Error(`Bot ${BOT_ID} is missing or archived.`);
const [botId, spaceId, userId] = bot.split("|");

for (const doc of docs) {
  const bytes = Buffer.byteLength(doc.content, "utf8");
  if (bytes > 8 * 1024) throw new Error(`${doc.path} is ${bytes} bytes; too large for a daily note.`);
}

const statements = [
  "BEGIN;",
  ...docs.map((doc) => {
    const body = quoted(doc.content, doc.path);
    return `
WITH upserted AS (
  INSERT INTO memory_documents (id, "spaceId", "userId", "botId", scope, path, content, revision, "createdAt", "updatedAt")
  VALUES ('mem-' || replace(gen_random_uuid()::text, '-', ''), ${quoted(spaceId, "spaceId")}, ${quoted(userId, "userId")}, ${quoted(botId, "botId")}, 'bot', ${quoted(doc.path, "path")}, ${body}, 1, now(), now())
  ON CONFLICT ("spaceId", scope, "botId", path) DO UPDATE
  SET content = EXCLUDED.content, revision = memory_documents.revision + 1, "updatedAt" = now()
  RETURNING id, revision
)
INSERT INTO memory_revisions (id, "documentId", revision, content, "createdAt")
SELECT 'rev-' || replace(gen_random_uuid()::text, '-', ''), id, revision, ${body}, now() FROM upserted;`;
  }),
  `DELETE FROM memory_documents WHERE "botId" = ${quoted(botId, "botId")} AND scope = 'bot' AND path IN (${removed.map((p) => quoted(p, p)).join(", ")});`,
  "COMMIT;",
];

psql(statements.join("\n"), { tuplesOnly: false });

const written = psql(
  `select path || '=' || length(content) || 'b@r' || revision from memory_documents where "botId" = ${quoted(botId, "botId")} and scope = 'bot' order by path;`,
).split("\n");
const total = Number(
  psql(
    `select coalesce(sum(length(content)), 0) from memory_documents where "spaceId" = ${quoted(spaceId, "spaceId")} and scope in ('bot', 'user');`,
  ),
);
const remaining = psql(
  `select string_agg(path, ', ' order by path) from memory_documents where "botId" = ${quoted(botId, "botId")} and path like 'memory/%';`,
);

console.log(
  JSON.stringify(
    {
      bot: botId,
      documents: written,
      dailyDocuments: remaining.split(", "),
      durableMemoryBytes: total,
      promptBudgetBytes: PROMPT_BUDGET_BYTES,
      headroomBytes: PROMPT_BUDGET_BYTES - total,
    },
    null,
    2,
  ),
);
