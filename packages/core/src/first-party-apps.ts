import { matchesWordPrefixes } from "./plugin-catalog.js";

/** A hosted MCP server the product offers by name, so it can be added in one click
 * instead of pasting a server URL. Each entry uses the server's own OAuth. */
export type FirstPartyMcpApp = {
  slug: string;
  name: string;
  endpoint: string;
  description: string;
  /** The provider refuses dynamic registration, so a hosted deployment needs an OAuth
   * client made in the provider's developer portal before anyone can sign in. */
  requiresOAuthClient: boolean;
};

export const FIRST_PARTY_MCP_APPS: readonly FirstPartyMcpApp[] = [
  {
    slug: "canva",
    name: "Canva",
    endpoint: "https://api.canva.com/connect/v1/mcp",
    description: "Create, edit, export, and comment on Canva designs, assets, and brand kits.",
    // Canva's MCP server has no dynamic registration, so a hosted deployment signs in
    // with a client made in the Canva Developer Portal, whose Redirect URLs list holds
    // this deployment's callback.
    requiresOAuthClient: true,
  },
];

/** The pending key while a first-party app is being added. */
export function firstPartyAppKey(slug: string): string {
  return `first-party:${slug}`;
}

/** First-party apps matching a browse query, by the same word-prefix rule as plugins. */
export function filterFirstPartyApps(query: string): FirstPartyMcpApp[] {
  const wanted = query.trim();
  if (!wanted) return [...FIRST_PARTY_MCP_APPS];
  return FIRST_PARTY_MCP_APPS.filter((app) =>
    matchesWordPrefixes([app.name, app.slug, app.description].join(" "), wanted),
  );
}
