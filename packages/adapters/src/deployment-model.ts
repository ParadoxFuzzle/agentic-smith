import type { ModelUsageLookup } from "@agentic-smith/adapter-kit";
import { getEnvApiKey } from "@earendil-works/pi-ai/compat";
import { OpenRouterUsageLookup } from "./openrouter-usage.js";
import { LOCAL_PROVIDER_ID, localModelIds } from "./pi-local-provider-id.js";

export const DEFAULT_OPENROUTER_MODEL_ID = "anthropic/claude-haiku-5.5";

/**
 * What Pi reports for a provider that authenticates from the host instead of a key: an AWS
 * profile or task role for Amazon Bedrock, Application Default Credentials for Vertex.
 */
const HOST_CREDENTIALS = "<authenticated>";

/** What a provider's host credentials are, for telling a user what a deployment runs on. */
const HOST_CREDENTIAL_SOURCES: Record<string, string> = {
  "amazon-bedrock": "AWS IAM",
  "google-vertex": "Google Cloud",
};

/** The env key that authenticates a deployment provider; unknown providers get none. */
function deploymentProviderKey(provider: string, env: NodeJS.ProcessEnv): string | undefined {
  const keys: Record<string, string | undefined> = {
    openrouter: env.OPENROUTER_API_KEY,
    anthropic: env.ANTHROPIC_API_KEY,
    deepseek: env.DEEPSEEK_API_KEY,
  };
  return keys[provider];
}

/** The kind of host credentials a provider authenticates with, e.g. "AWS IAM". */
export function hostCredentialSource(provider: string): string {
  return HOST_CREDENTIAL_SOURCES[provider] ?? "host";
}

/**
 * Whether the operator requires every account to connect a model of its own. The deployment
 * key then never funds a chat or run: callers see no usable deployment model, onboarding asks
 * each member for a connection, and a run without one is refused like any other missing model.
 */
function requireOwnModel(env: NodeJS.ProcessEnv): boolean {
  return env.AGENTIC_SMITH_REQUIRE_OWN_MODEL?.trim().toLowerCase() === "true";
}

/**
 * The deployment-wide model default: which provider a run falls back to when no user
 * credential applies, and the key for that provider.
 *
 * Keyless host authentication requires explicit opt-in and a model id. Bedrock resolves
 * its credential chain (including instance roles) at request time; local models must be
 * declared by the operator; other providers must report host credentials in the process
 * environment. Host credentials never become `key`.
 *
 * Vendor env names and model ids live here, in the adapter layer, not in core.
 */
export function resolveDeploymentModel(env: NodeJS.ProcessEnv = process.env) {
  const provider = env.PI_DEFAULT_PROVIDER?.trim() || "openrouter";
  const models: Record<string, string> = {
    openrouter: DEFAULT_OPENROUTER_MODEL_ID,
    anthropic: "claude-sonnet-5",
    deepseek: "deepseek-flash",
  };
  const explicitModel = env.PI_DEFAULT_MODEL?.trim();
  // An unknown provider gets no key rather than another vendor's.
  const key = deploymentProviderKey(provider, env);
  const hostCredentials =
    !key &&
    Boolean(explicitModel) &&
    env.PI_DEFAULT_CREDENTIALS?.trim() === "host" &&
    // Bedrock also resolves EC2 instance roles through IMDS at request time.
    (provider === LOCAL_PROVIDER_ID
      ? localModelIds(env).includes(explicitModel!)
      : provider === "amazon-bedrock" || getEnvApiKey(provider) === HOST_CREDENTIALS);
  // A BYOK-only deployment still reports where its default would be, but offers no key or
  // credential for a run to spend, and counts as having no deployment model at all.
  const ownModelRequired = requireOwnModel(env);
  return {
    provider,
    model: explicitModel || models[provider] || models.openrouter!,
    key: ownModelRequired ? undefined : key,
    configured: !ownModelRequired && (Boolean(key) || hostCredentials),
    hostCredentials: !ownModelRequired && hostCredentials,
  };
}

/**
 * The deployment-wide paid backup model: the model a run switches to when its primary is
 * rate-limited or unavailable. It runs on the deployment provider's key unless
 * PI_FALLBACK_PROVIDER names another provider with its own key; without a key it is not
 * offered, so a misconfiguration costs nothing instead of failing every run.
 */
export function resolveDeploymentFallback(env: NodeJS.ProcessEnv = process.env) {
  const model = env.PI_FALLBACK_MODEL?.trim();
  if (!model || requireOwnModel(env)) return undefined;
  const provider =
    env.PI_FALLBACK_PROVIDER?.trim() || env.PI_DEFAULT_PROVIDER?.trim() || "openrouter";
  const key = deploymentProviderKey(provider, env);
  return key?.trim() ? { provider, model, key } : undefined;
}

export function deploymentModelUsageLookup(): ModelUsageLookup | undefined {
  const model = resolveDeploymentModel();
  return model.provider === "openrouter" && model.key
    ? new OpenRouterUsageLookup(model.key)
    : undefined;
}
