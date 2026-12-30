# Deploying to leads.drdlearn.com

> Want a free **test** site with sample data for testers instead? See
> [RENDER.md](RENDER.md). This page is for the real engine.

## Fastest path: one command

On the server, as root:

```bash
git clone -b main https://github.com/edvisingu/drd-lead-engine.git /tmp/drd \
  && sudo bash /tmp/drd/deploy/install.sh
```

`main` is the branch to deploy; the student-build branch it used to name is merged. The script installs the
**committed** files of that checkout only (no local databases, `.env` files or
`tmp/`), and writes the installed commit to `/opt/drd-lead-engine/REVISION`.
Earlier versions of this page cloned a different repository
(`edvisingu/blueprint`); that code does not have the sending and unsubscribe
fixes, so do not use it.

It checks Node, installs the app and service, installs cloudflared, walks you
through Cloudflare authorization, creates the tunnel and DNS route, starts
everything, then prints your login password and the URL.

Re-run the same script to update; it never overwrites existing secrets.
To install the app only and wire up the network yourself, add `SKIP_TUNNEL=1`.

Everything below is the same process done manually, plus operations notes.

Two supported paths. Both end with the app on `https://leads.drdlearn.com`,
password-protected, with the database on local disk.

**Before either path, check the one thing that usually blocks it:**

```bash
node -v                        # must be 22.5.0 or newer
node -e "require('node:sqlite')"   # must print nothing (no error)
```

The app uses Node's built-in SQLite. On Node older than 22.5 it will not run.
`deploy/setup.sh` installs Node 22 from NodeSource if it is missing or too old.

---

## Path A — Cloudflare Tunnel (recommended)

Best fit when you already have a server and a Cloudflare account. The server
dials out to Cloudflare, so you open **no inbound ports**, need **no static IP**,
and get TLS without managing certificates. Your origin IP stays private.

**Requirement:** `drdlearn.com` must use Cloudflare nameservers. Porkbun stays
your registrar; Cloudflare becomes the DNS host. A tunnel route creates a CNAME
to `<tunnel-id>.cfargotunnel.com`, which only resolves inside Cloudflare DNS, so
this step is not optional for this path.

### 1. Move DNS to Cloudflare (one time, ~10 minutes to propagate)

1. Cloudflare dashboard → **Add a site** → `drdlearn.com` → Free plan.
2. Cloudflare imports your existing records. **Check them against Porkbun before
   continuing** — especially MX and TXT, or you will break email.
3. Cloudflare shows two nameservers. In **Porkbun → Domain Management →
   Authoritative Nameservers**, replace Porkbun's with Cloudflare's two.

### 2. Install the app on the server

```bash
sudo bash deploy/setup.sh          # installs to /opt, creates the drd user,
                                   # writes secrets, starts the systemd service
```

It prints a generated login password once. Save it. To choose your own instead:

```bash
sudo DRD_ADMIN_PASSWORD='your-password' bash deploy/setup.sh
```

Confirm it is up locally:

```bash
curl -fsS http://127.0.0.1:8080/v1/health
```

### 3. Create the tunnel

```bash
# install cloudflared (Debian/Ubuntu)
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
  | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
  | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared

cloudflared tunnel login                        # opens a browser to authorize
cloudflared tunnel create drd-lead-engine       # prints the tunnel id
cloudflared tunnel route dns drd-lead-engine leads.drdlearn.com
```

Copy `deploy/cloudflared-config.yml` to `/etc/cloudflared/config.yml` and replace
`<TUNNEL-ID>` in both places. Then run it as a service:

```bash
sudo cloudflared service install
sudo systemctl enable --now cloudflared
sudo systemctl status cloudflared
```

Visit **https://leads.drdlearn.com** and sign in.

### Optional: add Cloudflare Access

Zero Trust → Access → Applications → add `leads.drdlearn.com` and allow only
your email. That puts an identity check in front of the app's own password.

---

## Path B — Direct A record, keep DNS at Porkbun

Use this if you would rather not move nameservers. Requires a **static public
IP** and ports **80** and **443** open to the internet.

### 1. Porkbun DNS

Porkbun → `drdlearn.com` → **DNS Records** → add:

| Type | Host    | Answer              | TTL |
| ---- | ------- | ------------------- | --- |
| A    | `leads` | your server's IPv4  | 600 |

Add an `AAAA` record with the IPv6 address too if the server has one. Leave the
apex `drdlearn.com` record alone — this only adds a subdomain.

### 2. Install the app

```bash
sudo bash deploy/setup.sh
```

### 3. Terminate TLS with Caddy

```bash
sudo apt-get install -y caddy
```

Append the block in `deploy/Caddyfile` to `/etc/caddy/Caddyfile`, then:

```bash
sudo systemctl reload caddy
```

Caddy requests a Let's Encrypt certificate automatically on first request.
DNS must already resolve, or the certificate request fails.

---

## Operating it

```bash
sudo systemctl status drd-lead-engine      # is it running
sudo journalctl -u drd-lead-engine -f      # live logs
sudo systemctl restart drd-lead-engine     # after a config change
```

**Update to the latest code:**

```bash
sudo bash deploy/setup.sh                  # re-runs git fetch + reset, restarts
```

`setup.sh` will not overwrite `/etc/drd-lead-engine.env`, so your password and
session secret survive updates.

**Back up the database** — it is a single file:

```bash
sudo sqlite3 /var/lib/drd-lead-engine/drd.db ".backup '/root/drd-$(date +%F).db'"
```

**Reset to a clean seeded state:** stop the service, delete
`/var/lib/drd-lead-engine/drd.db*`, start it again. It does **not** re-seed: a
fresh database starts empty, with one disarmed organization and no contacts.
Demo data is only ever created by `npm run seed` (which sets `DRD_DEMO=1`).
Never run the seed against the pilot database. It refuses any database that
is not a demo or empty one (real contacts, consents, suppressions, sends or
mailboxes), so a wipe of the suppression list fails safe, but take a backup
first anyway (`npm run backup`, below).

---

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DRD_ADMIN_PASSWORD` | yes, when public | Login password. Server refuses to start public without it. |
| `DRD_SESSION_SECRET` | yes, when public | Signs session cookies. Changing it logs everyone out. |
| `DRD_PUBLIC` | yes | `1` enables HSTS, forces `Secure` cookies, enforces the two guards above. |
| `DRD_DB_PATH` | recommended | Where SQLite lives. Keep it outside the app directory so updates never touch it. |
| `PORT` / `HOST` | recommended | `8080` / `127.0.0.1` behind a proxy. |
| `DRD_TRUSTED_PROXY_HEADER` | recommended behind a proxy | Header the proxy sets to the real client address: `x-real-ip` (Caddy, set by `setup.sh`), `cf-connecting-ip` (cloudflared, set by `install.sh`), `fly-client-ip` (Fly). The login throttle and public-route rate limits key on it; without it every client shares the proxy's address. An existing `/etc/drd-lead-engine.env` is never rewritten, so add it by hand there. |
| `ANTHROPIC_API_KEY` | optional | Switches the AI layer from deterministic to live Claude calls. Needs the optional SDK installed. A failed call answers from the deterministic engine and logs an `[ai] ... fell back` warning. |
| `DRD_MODEL` | optional | Model for emails and research. Default `claude-opus-5-6`, which needs an Anthropic organization with standard 30-day data retention. |
| `DRD_CLASSIFY_MODEL` | optional | Model that sorts inbound replies. Default `claude-haiku-5-5`. |

## Security notes

- The browser never receives an API key. It authenticates with an httpOnly,
  `SameSite=Lax`, `Secure` session cookie that expires after 12 hours.
- API keys are for server-to-server callers (n8n, scripts) and are stored hashed.
- `/etc/drd-lead-engine.env` is `chmod 600`, root-owned, and holds the secrets.
- The service runs as an unprivileged `drd` user under systemd hardening, with
  write access only to the database directory.


## Backups and restore

`npm run backup` writes a consistent snapshot of `DRD_DB_PATH` while the server
keeps running (SQLite `VACUUM INTO`), into `DRD_BACKUP_DIR` (default: a
`backups/` folder next to the database). Each snapshot is checked: `PRAGMA
integrity_check` must be `ok`, and row counts for contacts, consents,
suppressions and sends must not be lower than the source. Files are mode 600
because they hold personal data. The newest `DRD_BACKUP_KEEP` (default 14) are
kept; only files the tool created are pruned.

Schedule it daily, and always run it before arming, before an upgrade and
before any manual SQL:

```bash
# systemd host, as the service user
sudo -u drd env DRD_DB_PATH=/var/lib/drd-lead-engine/drd.db node /opt/drd-lead-engine/server/data/backup.js
# Fly.io
fly ssh console -C "node /app/server/data/backup.js"
```

Copy backups off the machine: a backup on the same volume does not survive
losing the volume.

**Restore** (service stopped):

```bash
npm run restore -- /path/to/drd-YYYYMMDD-HHMMSS.db
# on a host: sudo -u drd env DRD_DB_PATH=/var/lib/drd-lead-engine/drd.db \
#   node /opt/drd-lead-engine/server/data/backup.js --restore /path/to/drd-YYYYMMDD-HHMMSS.db
```

It verifies the backup (integrity check), refuses to restore a file over
itself, and refuses while `$DRD_DB_PATH-wal` holds data (a sign the service is
still running; `--force` overrides). It then copies the backup next to the
database and checks the copy, writes a safety snapshot of the database it is
replacing (`pre-restore-*.db` in the backup folder, never pruned), renames the
copy into place, deletes the old `-wal` and `-shm` files and verifies the
result. It prints the restored row counts.

**A running server blocks the restore, even with `--force`.** The server writes
its pid to `$DRD_DB_PATH.server.pid` when it starts and removes it when it
stops. While that pid is alive, restore refuses with `server_running`: a
restore under a live server loses everything the server writes after the
rename, unsubscribes included, and an empty `-wal` does not prove the server is
stopped. Run `systemctl stop drd-lead-engine` (or stop the container) first. A
lock left by a crash names a dead pid and is ignored. The check only sees
servers on the same host: never restore from a second machine or container
that shares the database volume. Run one server per database: a second start
leaves the first server's lock alone, but once the first server stops, nothing
protects the second one from a restore.

Before the copy goes live it is made safe:

- A file without the app's tables is refused (`not_a_drd_database`), even
  with `--force`.
- **Every organization is disarmed**, with a `disarm` audit row by `restore`
  (listed under `disarmed`). `--force` does not skip this.
- **Suppressions and consent revocations** in the database being replaced are
  carried forward (`carriedForward`), so an unsubscribe recorded after the
  backup is not undone. If you restored to undo a mistaken mass-suppression,
  remove those rows by hand afterwards.
- **Sends recorded after the backup** are not carried forward. They are listed
  under `sendsNotInBackup`. Re-arming may send those steps again: check the
  mailbox's Sent folder for them first.

Then start the service, and check `/v1/readiness` and the suppression count
before re-arming. Practise this once on a copy before the pilot:

```bash
export DRD_DB_PATH="$PWD/tmp/restore-drill/drd.db"
DRD_DEMO=1 node server/data/seed.js "$DRD_DB_PATH"
npm run backup
# delete some rows, then:
npm run restore -- tmp/restore-drill/backups/drd-*.db   # counts come back
npm run readiness
```
