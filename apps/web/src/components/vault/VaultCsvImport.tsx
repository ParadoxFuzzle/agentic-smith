import type {
  SettingsScope,
  VaultCsvImportResult,
  VaultCsvSkipReason,
} from "@agentic-smith/contracts";
import { parseVaultCsv, VaultCsvError } from "@agentic-smith/contracts";
import { Button } from "@agentic-smith/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";
import { VaultPageHeader } from "./VaultPageHeader";

type Preview = { logins: number; skipped: number; truncated: boolean };

/**
 * Settings → Vault's import page: a password manager's CSV backup becomes vault logins. The file is
 * read here, parsed with the same rules the server applies, and only then sent once to be saved.
 */
export function VaultCsvImport({
  scope,
  onBack,
  onImported,
}: {
  scope: SettingsScope;
  onBack: () => void;
  /** Called after a run that saved at least one login, so the list behind reloads. */
  onImported: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<VaultCsvImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reasons: Record<VaultCsvSkipReason, string> = {
    "not-a-login": t`not a login`,
    "no-site": t`no site`,
    "no-password": t`no password`,
    "invalid-site": t`site isn't HTTPS`,
    duplicate: t`already in the vault`,
    limit: t`the vault is full`,
    invalid: t`couldn't be saved`,
  };

  function reset() {
    setPreview(null);
    setResult(null);
    setError(null);
  }

  async function choose(file: File | undefined) {
    reset();
    setFileName(file?.name ?? null);
    setCsv("");
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseVaultCsv(text);
      setCsv(text);
      setPreview({
        logins: parsed.entries.length,
        skipped: parsed.skipped.length,
        truncated: parsed.truncated,
      });
    } catch (err) {
      setError(err instanceof VaultCsvError ? err.message : t`Could not read this file`);
    }
  }

  async function run() {
    if (busy || !csv) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await rpc.vault.importCsv({ scope, csv });
      setResult(saved);
      // The passwords were sent once; the panel keeps only the counts.
      setCsv("");
      setPreview(null);
      setFileName(null);
      if (fileInput.current) fileInput.current.value = "";
      if (saved.imported > 0) onImported();
    } catch (err) {
      setError(errorText(err, t`Could not import the passwords`));
    } finally {
      setBusy(false);
    }
  }

  const skippedByReason = new Map<VaultCsvSkipReason, number>();
  for (const skipped of result?.skipped ?? [])
    skippedByReason.set(skipped.reason, (skippedByReason.get(skipped.reason) ?? 0) + 1);

  return (
    <div data-testid="vault-csv-import" className="flex flex-col gap-4">
      <VaultPageHeader
        title={t`Import passwords`}
        subtitle={t`From a password manager's CSV backup.`}
        onBack={onBack}
      />
      <p className="text-body-sm text-muted-foreground">
        <Trans>
          Each login is saved to this vault so your bots can sign in with it. The file is read here
          and its passwords are encrypted like every other item; the file itself is not kept.
        </Trans>
      </p>
      <label className="flex flex-col gap-1.5 text-body-sm text-muted-foreground">
        <Trans>CSV file</Trans>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          data-testid="vault-csv-file"
          disabled={busy}
          onChange={(event) => void choose(event.target.files?.[0])}
          className="text-body text-foreground file:me-3 file:rounded-full file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-body-sm"
        />
      </label>
      {fileName && preview ? (
        <div
          className="rounded-lg bg-muted/50 px-3.5 py-2.5 text-body-sm"
          data-testid="vault-csv-preview"
        >
          <p className="text-foreground">
            <Trans>
              {preview.logins} {preview.logins === 1 ? "login" : "logins"} to import from {fileName}
            </Trans>
          </p>
          {preview.skipped ? (
            <p className="text-muted-foreground">
              <Trans>{preview.skipped} rows will be skipped</Trans>
            </p>
          ) : null}
          {preview.truncated ? (
            <p className="text-muted-foreground">
              <Trans>Only the first 500 rows are imported.</Trans>
            </p>
          ) : null}
        </div>
      ) : null}
      {result ? (
        <div
          className="rounded-lg bg-muted/50 px-3.5 py-2.5 text-body-sm"
          data-testid="vault-csv-result"
        >
          <p className="text-foreground">
            <Trans>
              Imported {result.imported} {result.imported === 1 ? "login" : "logins"}.
            </Trans>
          </p>
          {skippedByReason.size ? (
            <ul className="mt-1 list-disc ps-4 text-muted-foreground">
              {[...skippedByReason].map(([reason, count]) => (
                <li key={reason}>
                  {count} {reasons[reason]}
                </li>
              ))}
            </ul>
          ) : null}
          {result.truncated ? (
            <p className="mt-1 text-muted-foreground">
              <Trans>Only the first 500 rows were read.</Trans>
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (result) onBack();
            else reset();
          }}
        >
          {result ? <Trans>Done</Trans> : <Trans>Clear</Trans>}
        </Button>
        <span className="flex-1" />
        <Button
          type="button"
          data-testid="vault-csv-import-run"
          disabled={busy || !preview || preview.logins === 0}
          onClick={() => void run()}
        >
          <FileUp />
          {busy ? <Trans>Importing…</Trans> : <Trans>Import logins</Trans>}
        </Button>
      </div>
    </div>
  );
}
