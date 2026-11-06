# Lokaler SAP-OData-MCP-Server

Diese Variante läuft ausschließlich auf `127.0.0.1`. Sie verwendet direkte SAP-Zugangsdaten über HTTPS, benötigt keine BTP-Dienste und keine zusätzliche MCP-Anmeldung. SAP-Berechtigungen gelten weiterhin. Der Server ist lokal nicht auf Leseoperationen beschränkt; die angebotenen Tools umfassen auch Schreiboperationen, soweit der SAP-Service und Benutzer diese erlauben.

## Schnellstart nach einem Clone

Voraussetzungen: Git, **Node.js 22 ab Version 22.23.4** (`>=22.23.4 <23`) mit `--use-system-ca`, npm und Netzwerk-/VPN-Zugriff auf das SAP-System. Windows, Linux und macOS verwenden dieselben npm-Befehle.

```sh
git clone https://github.com/Josia-WIAG/SAP_MCP_Server_local.git
cd SAP_MCP_Server_local
npm ci
npm run setup:local
```

Die bisherige BTP-Vorlage `.env.example` ist nicht die Vorlage für diesen Schnellstart. `setup:local` verwendet `config/local.env.example` und überschreibt eine vorhandene `.env` niemals.

In `.env` vier Angaben eintragen:

```dotenv
SAP_URL=https://your-sap-host:44300
SAP_CLIENT=100
SAP_USER=your-sap-user
SAP_PASSWORD="your-password"
```

Danach:

```sh
npm run check:local
npm run start:local
```

`check:local` validiert nur die lokale Konfiguration. Es prüft weder VPN noch SAP-Anmeldung und ruft SAP nicht auf. `start:local` baut den Quellcode und startet anschließend den Server mit dem Zertifikatsvertrauen des Betriebssystems.

MCP-Clients auf demselben Rechner verwenden **Streamable HTTP** und die URL `http://127.0.0.1:3000/mcp`. Der Server läuft im Terminal; Beenden mit Strg+C. Die automatische Discovery muss abgeschlossen sein, bevor Services zur Verfügung stehen. Die Metadaten eines Services werden erst bei Bedarf geladen.

## Einstellungen und bestehende Installationen

- `SAP_CLIENT` immer dreistellig angeben; führende Nullen bleiben erhalten.
- Die bestehende `.env` mit `destinations` als JSON funktioniert weiterhin. Ein solches JSON muss für den Schnellstart nicht neu geschrieben werden. Sobald `SAP_URL`, `SAP_USER` oder `SAP_PASSWORD` gesetzt sind, hat die einfache Konfiguration Vorrang und muss vollständig sein.
- Der Starter erstellt die benötigte SAP-Destination nur im Prozessspeicher. Er schreibt keine Passwörter in JSON-Dateien, Quellcode oder die Ausgabe von `check:local`.
- Die Vorlage enthält die BAS-Filter und die ausgewählten Kunden-/Finanzservices sowie das Limit 200. Verfügbarkeit und Berechtigungen hängen vom Zielsystem ab. Nicht zugelassene Services lassen sich nicht durch direkte IDs oder URLs nachladen.
- Bei belegtem Port `PORT` in `.env` ändern und die Client-URL entsprechend anpassen.
- Für weitere Unternehmenszertifikate `NODE_EXTRA_CA_CERTS` auf eine lokale PEM-Datei setzen. TLS-Prüfung nicht deaktivieren.
- Die optionale `config/odata-equivalences.s4w.example.json` enthält ausschließlich die auf S4W/100 bestätigte V2/V4-Lesepräferenz. Für dieses Ziel kann die zugehörige Zeile in `.env` aktiviert werden. Die Regel ist keine Gleichwertigkeitsbestätigung für andere Systeme.
- Falls SAP nur Browser-SSO erlaubt und keine geeignete direkte Anmeldung verfügbar ist, reicht dieser Schnellstart nicht aus. Er führt keinen automatischen Browser-SSO-Login durch.

## Codequalität

`npm run lint:check` prüft Servercode, Skripte und Tests ohne Änderungen. `npm run lint` führt zusätzlich die verfügbaren automatischen Korrekturen aus. Beide Befehle verwenden ausschließlich `eslint.config.ts`.

Die Konfiguration unterscheidet Node.js, CommonJS, Browsercode und Jest-Tests. Bestehende `any`-Typen bleiben als Warnungen sichtbar; die neuen OData-Hilfsmodule und die Discovery werden strenger geprüft. Andere Lint-Fehler müssen vor einem Commit behoben werden. Der Commit-Hook prüft auch `.mjs`- und `.cjs`-Dateien und formatiert die ausgewählten Dateien mit Prettier.

## Was absichtlich nicht im Repository liegt

Die echte `.env`, Passwörter, Zertifikate, SAP-Datenexporte, Protokolle, `node_modules/` und `dist/` bleiben durch Git-Ignore-Regeln ausgeschlossen. Nach dem Clone werden Abhängigkeiten installiert und Build-Ausgaben neu erzeugt. VPN und Zertifikatsvertrauen müssen auf dem jeweiligen Rechner eingerichtet sein.

Dieser Schnellstart ist für die lokale Variante gedacht. Der getrennt vorbereitete BTP-Stand verwendet weiterhin seine eigene Authentifizierung und Deployment-Konfiguration. Ein BTP-Deployment darf nicht aus dem lokalen Arbeitsstand mit Anmeldungsausnahme erstellt werden.
