"use client";

import { useActionState } from "react";
import { saveConnector, type SaveConnectorResult } from "../actions";
// Type only: pure.ts imports node:crypto and must not reach the browser bundle.
import type { ConnectorForm as ConnectorFormValues } from "@/lib/mcp-connector/pure";

const INPUT =
  "mt-1 block w-full rounded border border-neutral-700 bg-neutral-950 px-3 py-1.5 text-sm text-neutral-100";
const LABEL = "text-xs text-neutral-400";
const HELP = "mt-1 block text-xs text-neutral-500";

export function ConnectorForm({
  initial,
  tenantHint,
  consentDefaults,
}: {
  initial: ConnectorFormValues;
  tenantHint: string | null;
  consentDefaults: { title: string; body: string; allowLabel: string; denyLabel: string };
}) {
  const [state, formAction, pending] = useActionState<SaveConnectorResult, FormData>(
    saveConnector,
    null,
  );
  const v = state?.values ?? initial;

  return (
    <>
      {/* The key re-seeds the uncontrolled inputs from the values the action returned. */}
      <form key={JSON.stringify(v)} action={formAction} className="space-y-4">
        <label className="flex items-start gap-2">
          <input type="checkbox" name="enabled" defaultChecked={v.enabled} className="mt-0.5" />
          <span className="text-sm text-neutral-300">
            Enabled
            <span className="block text-xs text-neutral-500">
              While this is off, every connector address answers 404.
            </span>
          </span>
        </label>

        <label className="block">
          <span className={LABEL}>Client ID</span>
          <input
            name="client_id"
            defaultValue={v.clientId}
            autoComplete="off"
            spellCheck={false}
            className={`${INPUT} font-mono`}
          />
          <span className={HELP}>
            Your own choice. Enter the same value in Claude. It is not a secret.
          </span>
        </label>

        <label className="block">
          <span className={LABEL}>Allowed tenant IDs</span>
          <textarea
            name="tenant_ids"
            defaultValue={v.tenantIds}
            rows={3}
            spellCheck={false}
            className={`${INPUT} font-mono`}
          />
          <span className={HELP}>
            One per line. List only your own Microsoft tenant: any account in a listed
            tenant whose address matches one of your users connects as that user.
            {tenantHint && (
              <>
                {" "}
                Your Microsoft provider uses{" "}
                <span className="font-mono text-neutral-300">{tenantHint}</span>.
              </>
            )}
          </span>
        </label>

        <label className="block">
          <span className={LABEL}>Redirect URIs</span>
          <textarea
            name="redirect_uris"
            defaultValue={v.redirectUris}
            rows={3}
            spellCheck={false}
            className={`${INPUT} font-mono`}
          />
          <span className={HELP}>
            One per line. The addresses Claude may return the browser to.
          </span>
        </label>

        <label className="block">
          <span className={LABEL}>App name</span>
          <input name="app_name" defaultValue={v.appName} placeholder="Onebase" className={INPUT} />
          <span className={HELP}>Shown to Claude and on the consent page.</span>
        </label>

        <label className="block">
          <span className={LABEL}>Instructions</span>
          <textarea name="instructions" defaultValue={v.instructions} rows={3} className={INPUT} />
          <span className={HELP}>
            Optional. Text Claude receives when it connects, for example what the tools
            are for.
          </span>
        </label>

        <fieldset className="space-y-3 rounded border border-neutral-800 px-3 py-3">
          <legend className="px-1 text-xs text-neutral-400">Consent page</legend>
          <p className="text-xs text-neutral-500">
            <span className="font-mono text-neutral-300">{"{app}"}</span> and{" "}
            <span className="font-mono text-neutral-300">{"{email}"}</span> are replaced.
            Leave a field empty to use the wording shown.
          </p>
          <label className="block">
            <span className={LABEL}>Title</span>
            <input
              name="consent_title"
              defaultValue={v.consentTitle}
              placeholder={consentDefaults.title}
              className={INPUT}
            />
          </label>
          <label className="block">
            <span className={LABEL}>Body</span>
            <textarea
              name="consent_body"
              defaultValue={v.consentBody}
              placeholder={consentDefaults.body}
              rows={2}
              className={INPUT}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={LABEL}>Allow label</span>
              <input
                name="consent_allow"
                defaultValue={v.consentAllow}
                placeholder={consentDefaults.allowLabel}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className={LABEL}>Deny label</span>
              <input
                name="consent_deny"
                defaultValue={v.consentDeny}
                placeholder={consentDefaults.denyLabel}
                className={INPUT}
              />
            </label>
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={pending}
          className="rounded border border-neutral-700 bg-neutral-800 px-4 py-1.5 text-sm hover:bg-neutral-700 disabled:opacity-50"
        >
          {pending ? "Saving…" : "Save"}
        </button>
      </form>

      {/* Below the Save button, where the admin is looking after a save. */}
      {state && (
        <p
          role={state.ok ? "status" : "alert"}
          className={`mt-4 rounded border px-3 py-2 text-sm ${
            !state.ok
              ? "border-red-900/50 bg-red-950/30 text-red-300"
              : state.warn
                ? "border-amber-900/50 bg-amber-950/30 text-amber-300"
                : "border-emerald-900/50 bg-emerald-950/30 text-emerald-300"
          }`}
        >
          {state.message}
        </p>
      )}
    </>
  );
}
