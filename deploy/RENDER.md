# A free live test site on Render (with leadgen.drdverse.com)

This puts a **test copy** of the Lead Engine on the internet so anyone with the
password can try it. It uses Render's free plan and `render.yaml` in the repo
root. It costs nothing and needs no credit card.

It is a test site, not the real engine:

| | |
|---|---|
| Data | Generated sample data only (5 campaigns, 696 sample contacts, 35 replies). |
| Sending | Impossible. Sample contacts can never be sent to, sending is disarmed, no mailbox is connected, and Go live keeps 7 blocking checks failing. |
| Sign-in | One shared password that you choose. |
| Sleep | After 15 minutes with no visits it sleeps. The next visit wakes it in about a minute (Render shows a loading page). |
| Resets | Its disk is not kept. Each wake starts from fresh sample data, so testers' edits vanish after it sleeps. |

Testers must not import real people's details into it. Use made-up rows.

For the real engine, with real contacts and a database that persists, use
[DEPLOY.md](DEPLOY.md) instead.

---

## 1. Create the site (about 5 minutes)

1. Sign in at <https://dashboard.render.com> with GitHub. Free, no card.
2. Allow Render to read the `edvisingu/drd-lead-engine` repository when GitHub
   asks.
3. **New → Blueprint**. Pick `edvisingu/drd-lead-engine` and the branch to run
   (`main`, or `student-build/phase1-safe-parallel` until `render.yaml` is
   merged into `main`).
4. Render reads `render.yaml` and asks for two values:
   - **DRD_ADMIN_PASSWORD**: the password testers will share (12+ characters).
   - **DRD_PUBLIC_URL**: `https://leadgen.drdverse.com` if you will do step 2,
     otherwise leave it blank for now.
5. **Apply**. The first build takes 3 to 5 minutes. When it says **Live**, open
   the `https://drd-lead-engine-demo.onrender.com` address it shows (Render may
   add a suffix if the name is taken) and sign in.

If you left DRD_PUBLIC_URL blank, set it now to that `onrender.com` address:
service → **Environment** → edit → **Save**. It redeploys by itself.

Every push to the chosen branch redeploys the site automatically.

## 2. Use leadgen.drdverse.com (about 10 minutes, free)

### In Render

Service → **Settings → Custom Domains → Add** → `leadgen.drdverse.com`.
Render shows the target, `drd-lead-engine-demo.onrender.com` (use the exact
name it shows).

### In DNS

Where you add the record depends on who answers DNS for `drdverse.com`. In
Porkbun → **Domain Management** → `drdverse.com` → **Authoritative
Nameservers**:

- **Porkbun's own nameservers** (`*.porkbun.com`): Porkbun → `drdverse.com` →
  **DNS** → add a record:

  | Type | Host | Answer | TTL |
  |---|---|---|---|
  | CNAME | `leadgen` | `drd-lead-engine-demo.onrender.com` | 600 |

- **Cloudflare's nameservers** (common if the command centre runs through a
  Cloudflare Tunnel): add the same CNAME in Cloudflare → `drdverse.com` →
  **DNS**, and set it to **DNS only** (grey cloud), not Proxied, so Render can
  issue the certificate.

Back in Render, click **Verify**. Render issues the HTTPS certificate itself,
usually within a few minutes, sometimes up to an hour while DNS spreads. Then
set **DRD_PUBLIC_URL** to `https://leadgen.drdverse.com` and save.

This does not touch any other record. Email (MX, TXT) and the command centre's
records stay as they are.

## 3. Share it

Send testers:

- the address: `https://leadgen.drdverse.com` (or the onrender.com one),
- the password,
- this note: *the first visit can take a minute to wake up; everything is
  sample data and resets when the site sleeps; nothing can be emailed.*

`docs/TESTER-GUIDE.md` has what to test.

## Troubleshooting

| What you see | Cause and fix |
|---|---|
| Build fails | Service → **Logs**. The image is the repo's `Dockerfile` (Node 22). |
| Deploy stuck, logs say `REFUSING TO START: DRD_ADMIN_PASSWORD must be set` | Set DRD_ADMIN_PASSWORD under **Environment**. |
| "That password is not right" | Check DRD_ADMIN_PASSWORD under **Environment**. After 10 wrong tries from one address, sign-in pauses for 15 minutes. |
| Custom domain stays "Pending" | The CNAME is missing or wrong, or it is proxied through Cloudflare (switch it to DNS only). |
| Edits disappeared | Expected: the free disk resets each time the site sleeps. |

## Remove it

Render → the service → **Settings → Delete Web Service**, then delete the
`leadgen` CNAME. Nothing else depends on it.
