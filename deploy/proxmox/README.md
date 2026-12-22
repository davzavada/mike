# Mike na Proxmoxu

Runbook instance `mike.davidzavada.cz`. Hesla tady nejsou: leží jen
v `/opt/mike/.env` na CT 105 (práva 600).

## Co kde běží

- **CT 105 `mike`**: Debian 13, neprivilegovaný, `nesting=1,keyctl=1`, 4 vCPU,
  6 GB RAM, 4 GB swap, disk 32 GB na `local-lvm`. `eth0` 192.168.0.55 (jen
  odchozí provoz), `eth1` 10.10.10.6 (vnitřní síť `vmbr1`).
- V něm Docker Compose z `/opt/mike` (větev `deploy` forku `davzavada/mike`):
  Postgres, Auth (GoTrue), PostgREST, RustFS, Redis, backend, frontend
  a Word add-in (`word-addin`, port 3200).
  Databáze i soubory jsou v Docker svazcích na disku CT 105.
- Ven jde jen web (`10.10.10.6:3000`), úložiště (`10.10.10.6:9000`) a Word
  add-in (`10.10.10.6:3200`), vše přes Cloudflare Tunnel v CT 102. Ostatní porty poslouchají na loopbacku.
- Claude Code běží v kontejneru `backend`. Přihlášení uživatelů k předplatnému
  jsou ve svazku `claude_data` (`/data/claude/<id uživatele>`).
- Codex (předplatné ChatGPT) běží tamtéž, přihlášení jsou ve svazku
  `codex_data` (`/data/codex/<id uživatele>`). Je vypnutý, dokud v
  `/opt/mike/.env` není `CHATGPT_SUBSCRIPTION=on`.

```bash
ssh pve pct exec 105 -- bash                       # shell v CT
ssh pve pct exec 105 -- bash -c 'cd /opt/mike && docker compose ps'
ssh pve pct exec 105 -- bash -c 'cd /opt/mike && docker compose logs --tail 100 backend'
```

## První instalace

```bash
git clone -b deploy https://github.com/davzavada/mike.git /opt/mike
cd /opt/mike
deploy/proxmox/init-env.sh mike.davidzavada.cz mike-files.davidzavada.cz 10.10.10.6
deploy/proxmox/deploy.sh
```

`init-env.sh` vygeneruje všechna tajemství na serveru a existující `.env`
nepřepíše. Jejich výměna odhlásí uživatele a znečitelní uložené API klíče
(`docs/deployment.md`).

## Nasazení nové verze

```bash
ssh pve "pct exec 105 -- /opt/mike/deploy/proxmox/deploy.sh --pull"
```

Sestavení trvá několik minut. Skript skončí chybou, pokud web do pěti minut
neodpoví. Migrace databáze spouští služba `db-init` při každém startu.

Nová verze upstreamu: na Macu `git fetch upstream`, sloučit tag do `deploy`,
`git push`, pak příkaz výše.

## Účty

Registrace je vypnutá (`GOTRUE_DISABLE_SIGNUP=true`). Účet zakládá správce:

```bash
ssh -t pve "pct exec 105 -- /opt/mike/deploy/proxmox/add-user.sh nekdo@example.com"
```

Skript vypíše jednorázové heslo; uživatel si ho po přihlášení změní
v Nastavení → Zabezpečení → Heslo (bez e-mailu). E-maily se neposílají, takže
obnova zapomenutého hesla e-mailem nefunguje: smazat účet v `auth.users`
a založit ho znovu, nebo nastavit SMTP.

Každý uživatel si v Nastavení → API Keys připojí vlastní Claude předplatné,
nebo uloží vlastní API klíč (`docs/claude-subscription.md`). Se zapnutým
`CHATGPT_SUBSCRIPTION=on` tam jde stejně připojit i předplatné ChatGPT
(`docs/chatgpt-subscription.md`); přihlášení kódem zařízení si uživatel musí
povolit v nastavení zabezpečení ChatGPT.

## Konektory

V Nastavení → Konektory nabízí server jen **Google Drive** a vlastní
konektory přes **+ Custom** (Dawmain). Přednastavené konektory (Slack, Notion
apod.) a CourtListener vypíná `frontend/src/app/components/settings/connectorOffer.ts`,
Gmail a Kalendář proměnná `GOOGLE_WORKSPACE_DISABLED_PROVIDERS=gmail,google-calendar`
v `.env`.

### Google Drive

Mike nemá vlastního Google klienta; každá instalace si ho zakládá sama
v Google Cloud Console (`docs/google-workspace.md`). Jednorázově:

1. V projektu zapnout **Google Drive API** a **Google Picker API**.
2. Na souhlasové obrazovce (Google Auth Platform) zvolit typ *External*,
   povolit scopes `openid`, `userinfo.email` a `drive.file` a v režimu
   Testing přidat každý Google účet mezi testovací uživatele. Přihlášení
   v režimu Testing platí sedm dní, pak je potřeba Drive připojit znovu.
3. Vytvořit OAuth klienta typu *Web application*:
   - Authorized JavaScript origins: `https://mike.davidzavada.cz`
   - Authorized redirect URIs:
     `https://mike.davidzavada.cz/api/user/integrations/google-drive/oauth/callback`
4. Vytvořit API klíč pro Picker: omezit ho na weby
   `https://mike.davidzavada.cz/*` a na Google Picker API.
5. Opsat číslo projektu (Project number) z nastavení projektu.
6. Uložit vše na server (tajné hodnoty se při psaní nezobrazují):

   ```bash
   ssh -t pve "pct exec 105 -- /opt/mike/deploy/proxmox/set-google-oauth.sh"
   ```

Pak v Nastavení → Konektory → Google Drive → **Add**, a v jeho **Manage**
**Add files from Google Drive**: Mike vidí jen soubory, které vybereš nebo
sám vytvoří (scope `drive.file`).

Aby asistent našel na Disku cokoli (ne jen vybrané soubory), je v `.env`
`GOOGLE_DRIVE_READ_WHOLE_DRIVE=true` a na souhlasové obrazovce v Data access
přidaný scope `drive.readonly`. Pak v Konektorech Google Drive smazat a přidat
znovu. V projektovém chatu asistent umí soubor z Disku uložit do dokumentů
projektu (`google_drive_import_to_project`).

## Tunel

V CT 102, `/etc/cloudflared/config.yml`, tunel `dawmain-databaze`:

```yaml
  - hostname: mike.davidzavada.cz
    service: http://10.10.10.6:3000
  - hostname: mike-files.davidzavada.cz
    service: http://10.10.10.6:9000
  - hostname: word.davidzavada.cz
    service: http://10.10.10.6:3200
```

`mike-files` přijímá jen podepsané požadavky: prohlížeč na něj nahrává
a stahuje soubory přes URL, které vydá backend. Cloudflare omezuje jedno
nahrání na 100 MB.

## Word add-in

Služba `word-addin` (z `deploy/proxmox/docker-compose.override.yml`) se staví
při každém `deploy.sh` s adresami z `.env`: `FRONTEND_URL` a
`WORD_ADDIN_URL=https://word.davidzavada.cz`. Backend k tomu potřebuje
`AUTH_HANDOFF_ENCRYPTION_SECRET` (aspoň 32 znaků, `openssl rand -hex 32`),
jinak nenaběhne.

Načtení do Wordu: manifest je na `https://word.davidzavada.cz/manifest.xml`.
- **Word na webu:** Vložit → Doplňky → Moje doplňky → Nahrát můj doplněk →
  vybrat stažený `manifest.xml`.
- **Word pro Mac:** uložit `manifest.xml` do
  `~/Library/Containers/com.microsoft.Word/Data/Documents/wef/` (složku
  případně vytvořit), restartovat Word, pak Vložit → Doplňky → Moje doplňky.
- **Word pro Windows:** sdílená složka jako důvěryhodný katalog doplňků
  (Centrum zabezpečení → Důvěryhodné katalogy doplňků).

### Zkouška: úpravy ve Wordu přímo z prohlížeče

Dvojklik v prohlížeči otevře dokument v desktopovém Wordu a uložení se vrátí
rovnou do Mikea (WebDAV, `backend/src/modules/word-editing`). Zatím jen na
vzorových souborech v paměti backendu, databáze ani úložiště se netýká.
Zapíná se v `/opt/mike/.env` a po restartu backendu běží na
`https://word.davidzavada.cz/api/word-edit/<token>/`:

```bash
WORD_EDIT_TRIAL_TOKEN=<openssl rand -hex 32>
```

Kdo má odkaz, může vzorové soubory měnit. Vypnutí: řádek smazat a backend
znovu spustit. Přes `mike.davidzavada.cz` to nejde, Next.js metody WebDAV
odmítá.

## Zálohy a místo

- Před větší změnou: `ssh pve pct snapshot 105 pred-<zmena>`. Návrat:
  `pct rollback 105 pred-<zmena>`.
- Snapshot obsahuje databázi, soubory i přihlášení k předplatným.
- Thin pool `local-lvm` je přealokovaný. Sleduj `ssh pve lvs` (Data %);
  zaplněný pool poškodí data všech kontejnerů.
- Staré obrazy po několika nasazeních: `docker image prune -f` v CT 105.
