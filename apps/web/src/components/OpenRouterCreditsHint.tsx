import { openRouterCreditsRequired } from "@agentic-smith/core";
import { Trans } from "@lingui/react/macro";
import { TriangleAlert } from "lucide-react";

const OPENROUTER_CREDITS_URL = "https://openrouter.ai/settings/credits";

/** Warns when the selected model is billed by OpenRouter instead of running on its free routes. */
export function OpenRouterCreditsHint({
  provider,
  modelId,
  className = "",
}: {
  provider: string | null | undefined;
  modelId: string | null | undefined;
  className?: string;
}) {
  if (!openRouterCreditsRequired(provider, modelId)) return null;
  return (
    <p
      role="status"
      data-testid="openrouter-credits-hint"
      className={`flex gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-body-sm leading-[1.5] text-foreground ${className}`}
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <span>
        <Trans>This model needs OpenRouter credits.</Trans>{" "}
        <a
          href={OPENROUTER_CREDITS_URL}
          target="_blank"
          rel="noreferrer"
          className="font-medium underline underline-offset-2"
        >
          <Trans>Add credits</Trans>
        </a>{" "}
        <Trans>or choose the free router.</Trans>
      </span>
    </p>
  );
}
