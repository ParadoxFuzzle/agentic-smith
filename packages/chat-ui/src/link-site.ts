import { urlSite } from "@agentic-smith/core/egress";

/**
 * The site "Always open" trusts for a link: its registrable domain, so every subdomain is
 * included, while each tenant of a shared host stays its own site. The server stores the same.
 *
 * Kept apart from markdown parsing: the public suffix list is large, so it loads only when the
 * link prompt needs the site name.
 */
export function markdownLinkSite(url: string): string | undefined {
  return urlSite(url);
}
