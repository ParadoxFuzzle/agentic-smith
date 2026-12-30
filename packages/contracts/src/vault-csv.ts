import { z } from "zod";
import { isCloudMetadataHost } from "./network-host.js";
import { settingsScopeInput } from "./settings-scope.js";

/** A backup bigger than this is refused before anything is read from it. */
export const VAULT_CSV_MAX_BYTES = 1024 * 1024;
/** How many logins one import may add; the vault itself holds at most 100 items. */
export const VAULT_CSV_MAX_ROWS = 500;

/** Why a row in a password backup was not imported. */
export type VaultCsvSkipReason =
  | "not-a-login"
  | "no-site"
  | "no-password"
  | "invalid-site"
  | "duplicate"
  | "limit"
  | "invalid";

/** One login a backup row asks to save. The password is held only until it is stored. */
export type VaultCsvEntry = {
  /** The row in the file, with the header as row 1. */
  row: number;
  origin: string;
  title: string;
  note: string;
  username: string;
  password: string;
};

export type VaultCsvSkippedRow = { row: number; reason: VaultCsvSkipReason };

export type VaultCsvParseResult = {
  entries: VaultCsvEntry[];
  skipped: VaultCsvSkippedRow[];
  /** True when the file had more rows than one import takes. */
  truncated: boolean;
};

/** A backup that can't be read at all, with a message safe to show as it is. */
export class VaultCsvError extends Error {}

/**
 * The column each vault field is read from in common exports: Bitwarden, Chrome and Edge,
 * LastPass, 1Password, Dashlane and KeePassXC. Keys are already normalized.
 */
const COLUMN_ALIASES: Record<keyof Omit<VaultCsvEntry, "row" | "origin"> | "origin", string[]> = {
  origin: ["url", "login uri", "loginurl", "uri", "website", "web site", "site", "login"],
  title: ["name", "title", "item name", "account name"],
  note: ["note", "notes", "extra", "comments"],
  username: ["username", "login username", "loginusername", "user", "user name", "email"],
  password: ["password", "login password", "loginpassword", "pass", "pwd"],
};

const TYPE_ALIASES = ["type", "kind", "category"];

/** Lower case, without surrounding space, punctuation or the `*` some exports mark required. */
function normalizeHeader(cell: string): string {
  return cell
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/^[*"']+|[*"':]+$/g, "")
    .replace(/[\s_-]+/g, " ")
    .trim();
}

/** RFC 4180 records: quoted cells may hold commas, quotes (`""`) and newlines. */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    record.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    records.push(record);
    record = [];
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (quoted) {
      if (character !== '"') cell += character;
      else if (text[index + 1] === '"') {
        cell += '"';
        index++;
      } else quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === ",") endCell();
    else if (character === "\n") endRecord();
    else if (character === "\r") {
      if (text[index + 1] === "\n") index++;
      endRecord();
    } else cell += character;
  }
  if (cell.length > 0 || record.length > 0) endRecord();
  return records;
}

function siteOf(value: string): { origin?: string; invalid: boolean } {
  // A row can list several sign-in pages; the first HTTPS one is the site saved.
  const candidates = value
    .split(/[\s,;]+/)
    .map((candidate) => candidate.trim())
    .filter(Boolean);
  let invalid = false;
  for (const candidate of candidates) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      // An http page, an app scheme or a URL carrying a login is not a site a login can be typed into.
      if (url.protocol === "http:") invalid = true;
      continue;
    }
    if (isCloudMetadataHost(url.hostname)) {
      invalid = true;
      continue;
    }
    return { origin: url.origin, invalid: false };
  }
  return { invalid };
}

function firstValue(cells: string[], column: number | undefined): string {
  return column === undefined ? "" : (cells[column] ?? "");
}

function loginType(value: string): boolean {
  const type = value.trim().toLowerCase();
  return type === "" || type === "login" || type === "password" || type === "web account";
}

/**
 * Read a password manager's CSV backup into the logins it can add. Rows for notes, cards and
 * identities are skipped, as are rows without an HTTPS site or a password. Throws VaultCsvError
 * when the file is too big or has no site and password columns.
 */
export function parseVaultCsv(text: string): VaultCsvParseResult {
  if (text.length > VAULT_CSV_MAX_BYTES) throw new VaultCsvError("This file is too large");
  const [header, ...rows] = csvRecords(text.replace(/^\uFEFF/, ""));
  if (!header) throw new VaultCsvError("This file is empty");
  const columns = header.map(normalizeHeader);
  const column = (field: keyof typeof COLUMN_ALIASES) => {
    for (const alias of COLUMN_ALIASES[field]) {
      const index = columns.indexOf(alias);
      if (index !== -1) return index;
    }
    return undefined;
  };
  const siteColumn = column("origin");
  const passwordColumn = column("password");
  if (siteColumn === undefined || passwordColumn === undefined) {
    throw new VaultCsvError("This CSV needs a URL column and a password column");
  }
  const titleColumn = column("title");
  const noteColumn = column("note");
  const usernameColumn = column("username");
  const typeColumn = columns.findIndex((cell) => TYPE_ALIASES.includes(cell));

  const entries: VaultCsvEntry[] = [];
  const skipped: VaultCsvSkippedRow[] = [];
  // The same login twice in one backup is saved once.
  const seen = new Set<string>();
  let truncated = false;
  for (const [index, cells] of rows.entries()) {
    const row = index + 2;
    if (cells.every((cell) => cell.trim() === "")) continue;
    if (entries.length >= VAULT_CSV_MAX_ROWS) {
      truncated = true;
      break;
    }
    if (!loginType(firstValue(cells, typeColumn === -1 ? undefined : typeColumn))) {
      skipped.push({ row, reason: "not-a-login" });
      continue;
    }
    const password = firstValue(cells, passwordColumn);
    if (password.trim() === "") {
      skipped.push({ row, reason: "no-password" });
      continue;
    }
    const { origin, invalid } = siteOf(firstValue(cells, siteColumn));
    if (!origin) {
      skipped.push({ row, reason: invalid ? "invalid-site" : "no-site" });
      continue;
    }
    const username = firstValue(cells, usernameColumn).trim();
    if (username.length > 4096 || password.length > 4096) {
      skipped.push({ row, reason: "invalid" });
      continue;
    }
    const key = `${origin}\u0000${username.toLowerCase()}`;
    if (seen.has(key)) {
      skipped.push({ row, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    const named = firstValue(cells, titleColumn).trim();
    entries.push({
      row,
      origin,
      title: (named || new URL(origin).host.replace(/^www\./, "")).slice(0, 80),
      note: firstValue(cells, noteColumn).trim().slice(0, 200),
      username,
      password,
    });
  }
  return { entries, skipped, truncated };
}

export const VaultCsvSkipReasonSchema = z.enum([
  "not-a-login",
  "no-site",
  "no-password",
  "invalid-site",
  "duplicate",
  "limit",
  "invalid",
]);

export const VaultCsvImportInput = settingsScopeInput.extend({
  csv: z.string().min(1).max(VAULT_CSV_MAX_BYTES),
});
export type VaultCsvImportInput = z.infer<typeof VaultCsvImportInput>;

export const VaultCsvImportResult = z.object({
  imported: z.number().int().nonnegative(),
  skipped: z.array(
    z.object({ row: z.number().int().positive(), reason: VaultCsvSkipReasonSchema }),
  ),
  truncated: z.boolean(),
});
export type VaultCsvImportResult = z.infer<typeof VaultCsvImportResult>;
