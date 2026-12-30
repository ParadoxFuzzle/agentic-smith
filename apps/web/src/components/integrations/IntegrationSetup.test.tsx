// @vitest-environment jsdom
import { MCP_OAUTH_CLIENT_REQUIRED } from "@agentic-smith/contracts";
import type { ReactNode } from "react";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectMcpOauth } from "../../lib/mcp-connect";
import { IntegrationSetup } from "./IntegrationSetup";

const api = vi.hoisted(() => ({
  capabilities: { catalogSearch: vi.fn() },
  mcp: {
    servers: { list: vi.fn(), create: vi.fn() },
    assignments: { approve: vi.fn() },
  },
}));

vi.mock("../../lib/rpc", () => ({ rpc: api }));
vi.mock("../../lib/mcp-connect", () => ({ connectMcpOauth: vi.fn() }));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, i) => text + (i ? String(values[i - 1]) : "") + part, ""),
  }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.capabilities.catalogSearch.mockReset().mockResolvedValue({ enabled: true, results: [] });
  api.mcp.servers.list.mockReset().mockResolvedValue([]);
  api.mcp.servers.create.mockReset();
  api.mcp.assignments.approve.mockReset();
  vi.mocked(connectMcpOauth).mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("does not search on open without a query", async () => {
  await act(async () =>
    root.render(
      <StrictMode>
        <IntegrationSetup />
      </StrictMode>,
    ),
  );
  expect(host.querySelector("input")?.value).toBe("");
  expect(host.textContent).not.toContain("No remote MCP servers found");
  expect(api.capabilities.catalogSearch).not.toHaveBeenCalled();
});

it("searches the public catalog once for a query it opens with", async () => {
  await act(async () =>
    root.render(
      <StrictMode>
        <IntegrationSetup initialQuery="canva" />
      </StrictMode>,
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("No remote MCP servers found"));
  expect(host.querySelector("input")?.value).toBe("canva");
  expect(api.capabilities.catalogSearch.mock.calls).toEqual([
    [{ query: "canva", usePublicCatalog: true }],
  ]);
});

it("opens the server's OAuth client settings when none can be registered", async () => {
  api.capabilities.catalogSearch.mockResolvedValueOnce({
    enabled: true,
    results: [
      {
        domain: "google.com",
        name: "Gmail",
        description: "",
        pageUrl: null,
        surfaces: [
          {
            kind: "mcp",
            slug: "gmail",
            source: "https://gmailmcp.googleapis.com/mcp/v1",
            auth: null,
          },
        ],
      },
    ],
  });
  api.mcp.servers.create.mockResolvedValueOnce({ id: "srv-gmail" });
  vi.mocked(connectMcpOauth).mockRejectedValueOnce(
    Object.assign(new Error("Incompatible auth server"), { code: MCP_OAUTH_CLIENT_REQUIRED }),
  );
  const onNeedsOAuthClient = vi.fn();

  await act(async () =>
    root.render(<IntegrationSetup initialQuery="gmail" onNeedsOAuthClient={onNeedsOAuthClient} />),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Gmail"));
  const connect = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Connect",
  );
  await act(async () => connect?.click());

  await vi.waitFor(() => expect(onNeedsOAuthClient).toHaveBeenCalledWith("srv-gmail"));
  expect(host.textContent).not.toContain("Needs an OAuth client ID");
});
