import { describe, expect, it } from "vitest";
import { filterFirstPartyApps, FIRST_PARTY_MCP_APPS } from "./first-party-apps.js";

describe("first-party MCP apps", () => {
  it("offers Canva at its hosted server", () => {
    expect(FIRST_PARTY_MCP_APPS).toContainEqual(
      expect.objectContaining({ slug: "canva", endpoint: "https://api.canva.com/connect/v1/mcp" }),
    );
  });

  it("lists every app when nothing is searched", () => {
    expect(filterFirstPartyApps("").map((app) => app.slug)).toEqual(
      FIRST_PARTY_MCP_APPS.map((app) => app.slug),
    );
  });

  it("finds an app by brand name or by what it does", () => {
    expect(filterFirstPartyApps("canv").map((app) => app.slug)).toEqual(["canva"]);
    expect(filterFirstPartyApps("designs").map((app) => app.slug)).toEqual(["canva"]);
  });

  it("leaves out apps that do not match", () => {
    expect(filterFirstPartyApps("stripe")).toEqual([]);
  });
});
