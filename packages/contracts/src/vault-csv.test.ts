import { describe, expect, it } from "vitest";
import { parseVaultCsv, VaultCsvError } from "./vault-csv.js";

describe("parseVaultCsv", () => {
  it("reads a Chrome or Edge export", () => {
    const parsed = parseVaultCsv(
      [
        "name,url,username,password,note",
        "GitHub,https://github.com/login,octo@example.test,fake-password-1,Work",
        'Bank,"https://bank.example.test/sign-in?next=/",jamie,"pa,ss""word",,',
      ].join("\n"),
    );
    expect(parsed.entries).toEqual([
      {
        row: 2,
        origin: "https://github.com",
        title: "GitHub",
        note: "Work",
        username: "octo@example.test",
        password: "fake-password-1",
      },
      {
        row: 3,
        origin: "https://bank.example.test",
        title: "Bank",
        note: "",
        username: "jamie",
        password: 'pa,ss"word',
      },
    ]);
    expect(parsed.skipped).toEqual([]);
    expect(parsed.truncated).toBe(false);
  });

  it("reads a Bitwarden export and skips its notes and cards", () => {
    const parsed = parseVaultCsv(
      [
        "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
        "Work,0,login,Fastmail,,,0,https://app.fastmail.com/login,glenn,fake-password-2,",
        "Work,0,note,Passport,,,,,,,",
        "Work,0,card,Visa,,,,,,,",
      ].join("\n"),
    );
    expect(parsed.entries).toEqual([
      {
        row: 2,
        origin: "https://app.fastmail.com",
        title: "Fastmail",
        note: "",
        username: "glenn",
        password: "fake-password-2",
      },
    ]);
    expect(parsed.skipped).toEqual([
      { row: 3, reason: "not-a-login" },
      { row: 4, reason: "not-a-login" },
    ]);
  });

  it("keeps the first HTTPS site of a row and names an untitled login by its host", () => {
    const parsed = parseVaultCsv(
      'url,username,password\n"http://old.example.test,https://www.example.test/account",jamie,fake-password-3',
    );
    expect(parsed.entries).toEqual([
      {
        row: 2,
        origin: "https://www.example.test",
        title: "example.test",
        note: "",
        username: "jamie",
        password: "fake-password-3",
      },
    ]);
  });

  it("skips rows without a password, without a site, or on a site a login can't use", () => {
    const parsed = parseVaultCsv(
      [
        "url,username,password",
        "https://one.example.test,user,",
        ",user,fake-password-4",
        "http://plain.example.test,user,fake-password-5",
        "androidapp://com.example,user,fake-password-6",
        "https://two.example.test,user,fake-password-7",
        "https://169.254.169.254,user,fake-password-8",
      ].join("\n"),
    );
    expect(parsed.entries.map((entry) => entry.origin)).toEqual(["https://two.example.test"]);
    expect(parsed.skipped).toEqual([
      { row: 2, reason: "no-password" },
      { row: 3, reason: "no-site" },
      { row: 4, reason: "invalid-site" },
      { row: 5, reason: "no-site" },
      { row: 7, reason: "invalid-site" },
    ]);
  });

  it("saves the same site and username once, and keeps one with no username", () => {
    const parsed = parseVaultCsv(
      [
        "name,url,username,password",
        "One,https://one.example.test,jamie,fake-password-9",
        "One again,https://one.example.test/JAMIE,jamie,fake-password-10",
        "Wifi,https://wifi.example.test/,,fake-password-11",
      ].join("\n"),
    );
    expect(parsed.entries.map((entry) => entry.username)).toEqual(["jamie", ""]);
    expect(parsed.skipped).toEqual([{ row: 3, reason: "duplicate" }]);
  });

  it("refuses a file it cannot read and one too large to import", () => {
    expect(() => parseVaultCsv("name,url,note\nx,https://x.example.test,")).toThrow(VaultCsvError);
    expect(() => parseVaultCsv("")).toThrow(VaultCsvError);
    const header = "url,username,password\n";
    const big = header + "https://x.example.test,u,".padEnd(1024 * 1024 + 1, "a");
    expect(() => parseVaultCsv(big)).toThrow(VaultCsvError);
  });

  it("stops after the row limit", () => {
    const rows = Array.from(
      { length: 505 },
      (_, index) => `https://site-${index}.example.test,user,fake-password-${index}`,
    );
    const parsed = parseVaultCsv(["url,username,password", ...rows].join("\n"));
    expect(parsed.entries).toHaveLength(500);
    expect(parsed.truncated).toBe(true);
  });
});
