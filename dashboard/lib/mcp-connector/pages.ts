import { escapeHtml, fillTemplate, type ConnectorConfig } from "./pure";

// The connector's only HTML: the consent page and the error page a person sees
// in the browser. No form-action in the CSP: Chrome applies it to the redirect
// that follows the form post, which would block the return to Claude.
//
// The policy is stated twice on purpose. next.config.ts sets Content-Security-Policy
// and Referrer-Policy on every route, and its values win over a route's own, so the
// meta tags in <head> carry the stricter policy; these response headers take effect
// only if that global configuration is ever removed. frame-ancestors is ignored in a
// meta tag, so it stays header-only (the global header sends it too).
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

const STYLE = `body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;color:#1f2937}
form{display:flex;gap:.75rem;margin-top:1.5rem}button{font:inherit;padding:.5rem 1.25rem;border-radius:.375rem;border:1px solid #d1d5db;background:#fff;cursor:pointer}
button[value=allow]{background:#111827;border-color:#111827;color:#fff}`;

// `title` and `body` must already be escaped.
function page(title: string, body: string, status: number): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

export function consentPage(cfg: ConnectorConfig, input: { connectionId: string; email: string }): Response {
  // Fill first, escape after: neither the operator's template nor a value can inject markup.
  const t = (s: string) => escapeHtml(fillTemplate(s, { app: cfg.appName, email: input.email }));
  const title = t(cfg.consent.title);
  return page(
    title,
    `<h1>${title}</h1><p>${t(cfg.consent.body)}</p>` +
      `<form method="post" action="/auth/v1/oauth/consent">` +
      `<input type="hidden" name="c" value="${escapeHtml(input.connectionId)}">` +
      `<button type="submit" name="decision" value="allow">${t(cfg.consent.allowLabel)}</button>` +
      `<button type="submit" name="decision" value="deny">${t(cfg.consent.denyLabel)}</button>` +
      `</form>`,
    200,
  );
}

export function errorPage(message: string, status: number): Response {
  return page("Cannot connect", `<h1>Cannot connect</h1><p>${escapeHtml(message)}</p>`, status);
}
