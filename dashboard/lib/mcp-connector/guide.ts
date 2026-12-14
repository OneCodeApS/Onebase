// The setup guide an operator downloads from Authentication → MCP connector and
// sends to the customer: what their Claude owner, Entra administrator and staff
// must do. In Danish, for the customer's people. Built from the saved settings,
// so the values are exactly what the connector accepts.
//
// Imports nothing and uses only erasable TypeScript: the unit test loads it with
// plain Node. One self-contained file: no scripts, nothing loaded from elsewhere.

export type GuideInput = {
  appName: string;
  address: string;
  clientId: string;
  tenantIds: string[];
  microsoftAppId: string | null;
  tools: { name: string; readOnly: boolean }[];
  // The consent page's allow button, as configured ("Allow" by default).
  allowLabel: string;
  generatedOn: string;
};

export const GUIDE_FILENAME = "claude-connector-guide.html";

const esc = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const STYLE = `
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; line-height: 1.5;
         max-width: 46rem; margin: 2rem auto; padding: 0 1.5rem; }
  h1 { font-size: 1.6rem; margin-bottom: 0.25rem; }
  h2 { font-size: 1.2rem; margin-top: 2rem; border-bottom: 1px solid #ddd; padding-bottom: 0.25rem; }
  .lead { color: #333; }
  .who { color: #555; font-style: italic; margin-top: -0.5rem; }
  table { border-collapse: collapse; margin: 0.75rem 0; width: 100%; }
  th, td { text-align: left; vertical-align: top; padding: 0.4rem 0.6rem; border: 1px solid #ddd; }
  th { width: 11rem; background: #f6f6f6; font-weight: 600; }
  code { font-family: ui-monospace, Consolas, monospace; background: #f3f3f3; padding: 0.05rem 0.3rem;
         border-radius: 3px; word-break: break-all; }
  .note { background: #fff8e1; border-left: 4px solid #f0b400; padding: 0.5rem 0.75rem; margin: 0.75rem 0; }
  footer { margin-top: 2.5rem; color: #666; font-size: 0.85rem; border-top: 1px solid #ddd; padding-top: 0.5rem; }
  @media print { body { margin: 0; max-width: none; } h2 { break-after: avoid; } table, .note { break-inside: avoid; } }
`;

export function connectorGuideHtml(g: GuideInput): string {
  const app = esc(g.appName);
  const tools =
    g.tools.length === 0
      ? `<p>Der er endnu ingen værktøjer. Connectoren kan godt sættes op nu; værktøjerne dukker op i Claude, når de er tilføjet.</p>`
      : `<ul>${g.tools
          .map((t) => `<li><code>${esc(t.name)}</code>: ${t.readOnly ? "kun læsning" : "kan ændre data"}</li>`)
          .join("")}</ul>`;
  const tenants = g.tenantIds.map((t) => `<li><code>${esc(t)}</code></li>`).join("");
  const appIdRow = g.microsoftAppId
    ? `<table><tr><th>App-id (client ID)</th><td><code>${esc(g.microsoftAppId)}</code></td></tr></table>`
    : "";
  const enterpriseApp = g.microsoftAppId
    ? "enterprise-applikationen med app-id'et ovenfor"
    : `den enterprise-applikation, der bruges til login i ${app}`;

  return `<!DOCTYPE html>
<html lang="da">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sådan forbinder I Claude til ${app}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Sådan forbinder I Claude til ${app}</h1>
<p class="lead">Med denne connector kan jeres medarbejdere bruge ${app} gennem Claude med værktøjerne nedenfor. Hver medarbejder logger selv ind med sin Microsoft-arbejdskonto, og Claude arbejder derefter i ${app} som den medarbejder og ser kun det, medarbejderen selv har adgang til. Claude får ikke adgang til jeres Microsoft 365 (mail, filer, kalender): Microsoft-login bruges kun til at bekræfte, hvem medarbejderen er.</p>

<h2>Hvad Claude kan</h2>
${tools}

<h2>1. Ejeren af jeres Claude-organisation</h2>
<p class="who">Gøres én gang for hele organisationen.</p>
<ol>
<li>Åbn organisationens indstillinger i Claude (<em>Organization settings</em>), og vælg <em>Connectors</em>.</li>
<li>Tilføj en brugerdefineret connector (<em>Add custom connector</em>), og udfyld:
<table>
<tr><th>Navn (Name)</th><td>${app}</td></tr>
<tr><th>URL</th><td><code>${esc(g.address)}</code><br>Skriv adressen præcis som her, uden skråstreg til sidst.</td></tr>
<tr><th>OAuth Client ID</th><td><code>${esc(g.clientId)}</code><br>Feltet findes under <em>Advanced settings</em> (avancerede indstillinger).</td></tr>
<tr><th>OAuth Client Secret</th><td>Lad feltet være tomt.</td></tr>
</table>
</li>
<li>Gem connectoren. Den er nu tilgængelig for organisationens medlemmer, som hver især forbinder den (se afsnit 3).</li>
</ol>
<p class="note">Claudes menuer kan hedde lidt andet end her. Det vigtige er værdierne i tabellen.</p>

<h2>2. Jeres Entra-administrator (Microsoft)</h2>
<p>Medarbejderne logger ind med deres Microsoft-arbejdskonto. Kun konti fra disse tenants kan forbinde:</p>
<ul>${tenants}</ul>
${g.microsoftAppId ? `<p>Login sker gennem denne Microsoft-app:</p>\n${appIdRow}` : ""}
<ul>
<li>Giv samtykke til appen for hele organisationen (<em>admin consent</em>), hvis det ikke allerede er gjort, før medarbejderne forbinder. Det er nødvendigt, hvis I slår brugertildeling til, og hvis appen er registreret i en anden tenant end jeres; i det tilfælde dukker den først op under <em>Enterprise applications</em>, når nogen har givet samtykke.</li>
<li>Vil I styre, hvem der kan logge ind, kan I slå <em>Kræv brugertildeling</em> (<em>Assignment required</em>) til på ${enterpriseApp}. Det er den samme app, som bruges til det almindelige Microsoft-login i ${app}, så tildel alle, der skal kunne logge ind i ${app}, ikke kun dem, der skal bruge Claude. Microsoft afviser alle andre fra jeres tenant, både i Claude og i ${app}.</li>
</ul>

<h2>3. Til medarbejderne</h2>
<p class="who">Dette afsnit kan sendes videre.</p>
<ol>
<li>Åbn Claude, gå til <em>Settings</em> → <em>Connectors</em>, og find ${app}.</li>
<li>Vælg <em>Connect</em> (Forbind). Du sendes videre til Microsofts login: log ind med din arbejdskonto.</li>
<li>På siden, der følger, ser du, hvad Claude får adgang til. Vælg <strong>${esc(g.allowLabel)}</strong>.</li>
<li>Nu kan du bede Claude om hjælp med ${app} i en samtale.</li>
</ol>
<p>Claude ser kun det, du selv har adgang til i ${app}. Forbindelsen kan fjernes igen under <em>Settings</em> → <em>Connectors</em> i Claude.</p>

<h2>Hvis noget driller</h2>
<ul>
<li><strong>Claude beder dig om at forbinde igen.</strong> Forbindelsen er udløbet eller fjernet, fx efter 30 dage uden brug. Forbind igen som i afsnit 3.</li>
<li><strong>Microsoft afviser dit login</strong> (fx fordi du ikke er tildelt appen, eller fordi den kræver administratorgodkendelse). Kontakt jeres Entra-administrator (afsnit 2).</li>
<li><strong>Der står »This account cannot connect« efter login.</strong> Enten hører din Microsoft-konto til en tenant, der ikke står i afsnit 2, eller også findes der ingen aktiv bruger i ${app} med samme e-mailadresse som din Microsoft-konto. Kontakt den, der har sendt jer denne guide.</li>
<li><strong>Et værktøj mangler.</strong> Start en ny samtale, og tjek i samtalens værktøjsmenu, at ${app} er slået til. Mangler værktøjet stadig, så afbryd forbindelsen og forbind igen. Hjælper det ikke, så kontakt den, der har sendt jer denne guide.</li>
</ul>

<footer>Genereret ${esc(g.generatedOn)} ud fra opsætningen af ${app}. Ændres opsætningen, får I en ny udgave af guiden.</footer>
</body>
</html>
`;
}
