# Deploying Market Auction

How to put the site on a server, keep it running, and get it back after a failure.
Everything here was written against the code as it is; what was **not** run for real is
said plainly in [What was and was not tested](#what-was-and-was-not-tested).

## What runs where

```
visitor ──HTTPS──► Cloudflare (optional) ──► web (Caddy)
                                               ├── the client's files
                                               └── /api, /socket.io, /share, /sitemap.xml
                                                     ├──► api-1 ┐
                                                     └──► api-2 ┴──► PostgreSQL
```

- **web**: Caddy. Serves the built client, obtains the HTTPS certificate, and passes
  the server's addresses to the API instances. Client and API share one address, so
  the session cookie is first-party and no cross-origin rules apply.
- **api-1, api-2**: the same image twice. Either can be stopped while the other
  serves. Both run the timed jobs (closing auctions, settling fees, sending emails);
  each job takes its work under a database lock, so two instances never do it twice.
  Live updates travel through PostgreSQL, so no Redis and no sticky sessions.
- **PostgreSQL 18**: the only place state lives, apart from uploaded files.
- **Uploaded files**: a volume shared by both instances (`MEDIA_STORAGE=disk`), or an
  S3-compatible bucket (`MEDIA_STORAGE=s3`), which is required as soon as the API
  runs on more than one machine.

One machine with 2 vCPU and 4 GB is enough to start. The load test below ran the whole
stack and the load generator on one desktop.

## Before the first deploy

1. **Rotate every credential that was in `server/.env`** (SendGrid, Twilio, the old
   storage keys, the old MongoDB password). They lived in a working copy for months;
   treat them as known. Create new ones in each provider's dashboard and revoke the old.
2. A domain, with its DNS pointing at the machine.
3. SendGrid: a verified sender domain (SPF, DKIM). Twilio: a sending number that may
   send to Israel. Both are **required**: the server refuses to start in production
   without them, because verification codes have nowhere to go.
4. Cloudflare Turnstile (free): create a widget, note the site key and the secret.
   **Required**: registering and asking for a code send paid text messages, and the
   server refuses to start in production without the secret.
5. The details for the legal pages (operator name and number, address, contacts, the
   accessibility coordinator) and the lawyer's approval of the texts
   (`docs/legal-review.md`).

## First deploy

```bash
git clone <the repository> /opt/market-auction && cd /opt/market-auction
cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
# Fill deploy/.env in. Generate the two secrets:
openssl rand -hex 32   # AUTH_SECRET
openssl rand -hex 24   # POSTGRES_PASSWORD (also inside DATABASE_URL)

docker compose -f deploy/docker-compose.yml --env-file deploy/.env build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps
curl -fsS https://YOUR-DOMAIN/health
```

`up` runs the `migrate` service first; the API instances start only after it succeeded.

### The first administrator

There is no default administrator and no way to become one from the site.

1. Register on the site like anyone else and confirm the email and the phone.
2. Open **Account** and turn two-step sign-in on with an authenticator app. Keep the
   recovery codes somewhere that is not the phone.
3. Only then promote the account in the database:
   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec postgres \
     psql -U auction -d auction -c "update users set role = 'admin' where email = 'you@example.co.il' and totp_enabled_at is not null"
   ```
   `UPDATE 0` means step 2 was skipped. (An administrator without two-step sign-in has
   no administrator powers anyway, but an account that is promoted first is one that a
   stolen password can enrol.)
4. Further administrators are promoted from the admin dashboard. The dashboard refuses
   to promote an account that has not done step 2, and an administrator cannot turn
   their own two-step sign-in off.

An administrator who lost both the phone and the recovery codes: take the role away,
clear the second step, and let them go through steps 2 and 3 again.

```sql
update users set role = 'user', totp_secret = null, totp_enabled_at = null, totp_last_step = null where email = '...';
delete from totp_recovery_codes where user_id = (select id from users where email = '...');
delete from sessions where user_id = (select id from users where email = '...');
```

### Switching deposits and fees on

Off until an administrator turns them on, and they cannot be turned on while
`PAYMENT_PROVIDER=none`. A real provider is one new implementation of the interface in
`api/src/services/payments.ts`; none exists yet (see [Still open](#still-open)).

## Behind Cloudflare

Recommended: DDoS protection, the WAF, and caching of the client's files and public
photos.

- SSL mode **Full (strict)**. Caddy keeps obtaining its own certificate if the DNS
  record is "DNS only" during the first start; otherwise install a Cloudflare origin
  certificate and point Caddy at it with a `tls cert key` line.
- Caddy must be told that Cloudflare's addresses are proxies, or every visitor
  appears to come from Cloudflare (which would make the per-address limits and the
  risk engine useless). Add to the top of `deploy/Caddyfile`, with Cloudflare's
  published ranges (<https://www.cloudflare.com/ips/>):
  ```
  {
  	servers {
  		trusted_proxies static 173.245.48.0/20 103.21.244.0/22 ...
  	}
  }
  ```
  Keep `TRUST_PROXY=1`: Caddy then hands the API the visitor's real address.
- Cache rule: cache `/assets/*` and `/api/media/public/*` (both never change under
  the same address). Never cache anything else under `/api`.
- WebSockets: on (the default).
- Close the machine's ports 80 and 443 to everything but Cloudflare's ranges, so the
  origin cannot be reached around it.

## Releasing a new version

```bash
cd /opt/market-auction && git pull
docker compose -f deploy/docker-compose.yml --env-file deploy/.env build
# Database changes first. Migrations are written so the running version keeps working.
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm migrate
# One instance at a time: the other keeps serving.
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-deps api-1
sleep 20
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-deps api-2
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-deps web
```

An instance being replaced finishes its requests in flight (up to 30 seconds), and
browsers reconnect their live connection to the other one and reload their data.
Avoid releasing in the last minutes of a busy auction all the same.

**Rolling back:** check the previous commit out, build, and bring the services up
again. A migration is not rolled back by this; if the release added one, the previous
code must still run against the new schema (additive changes do), otherwise restore
the backup taken before the release.

## Backups and restoring

- **Database:** `deploy/backup.sh` from cron (hourly is a sensible start: an hour of
  bids is the most that can be lost). It writes a compressed dump, checks it can be
  read, and deletes dumps older than `KEEP_DAYS`. **Copy the dumps off the machine**;
  the script shows where to add that. With a managed PostgreSQL use its point-in-time
  recovery and keep this script as a second, independent copy.
- **Uploaded files:** with `disk`, back the `media` volume up as well
  (`docker run --rm -v deploy_media:/data -v /var/backups:/out alpine tar czf /out/media.tgz /data`).
  With `s3`, turn on versioning in the bucket.
- **`deploy/.env`:** keep a copy in a password manager. Without `AUTH_SECRET` nobody's
  two-step sign-in works after a restore.
- **Drill:** `deploy/restore-drill.sh` restores the newest dump into a scratch
  database, prints row counts beside the live ones, and drops it. Run it once after
  setting backups up and then monthly. A backup that was never restored is a hope.

**Restoring for real** (the database is lost or wrong):

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env stop api-1 api-2
docker compose ... exec -T postgres psql -U auction -d postgres -c "drop database auction" -c "create database auction"
docker compose ... exec -T postgres pg_restore -U auction -d auction --no-owner < /var/backups/market-auction/auction-<stamp>.dump
docker compose ... up -d
```

Auctions whose end passed while the site was down close on the first run of the jobs,
with whatever bids they had. If the outage was long, **pause the marketplace before
bringing the API up** (set `auctions_paused = true` in `system_config`, or start one
instance with `RUN_JOBS=false` and press *Pause all* in the dashboard): when it is
resumed, every running auction gets the paused time back.

## Watching it

- `GET /health` answers 200 when the API can reach the database. Point an uptime
  monitor at `https://YOUR-DOMAIN/health`.
- Logs are JSON on standard output (`docker compose logs -f api-1 api-2`). Lines at
  level 50 and above are errors. The address of a private file is logged without its
  signature.
- The admin dashboard's status card shows each service from what is configured; its
  log of outside calls shows email, SMS and registry failures.
- Worth an alert: `/health` failing; error-level log lines; rows in `fees` with status
  `failed`; rows in `notifications` with status `failed`; disk space of the database
  and media volumes; certificate expiry (Caddy renews by itself, the alert is for when
  it cannot).
- No error-tracking service is wired in. Sentry's Node SDK is a small addition once
  there is an account for it.

## Settings

`deploy/.env.example` lists every setting with a comment. The ones that bite:

| Setting | Why it matters |
| --- | --- |
| `AUTH_SECRET` | Signs codes, links to private files, and seals two-step keys. Changing it signs everyone out and locks out two-step sign-in. The value from an example file is refused in production. |
| `CLIENT_URL` | The only origin whose pages may change anything. A wrong value makes every form fail with "origin not allowed". In production it must be `https://` and not this machine, or the server refuses to start. |
| `TRUST_PROXY` | Number of proxies in front of the API (1: Caddy). Too high lets visitors forge their address; too low makes everyone share one. |
| `MEDIA_BASE_URL` | Stored nowhere: photo addresses are built from it on every response, so it can change later. |
| `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY` | Both, always. The server refuses to start in production without the secret; the secret without the site key makes sign-in impossible (the pages cannot produce a token). |
| `PAYMENT_PROVIDER` | `sandbox` is refused in production. |
| `ADMIN_2FA_REQUIRED` | Leave unset. `false` is refused in production. |
| `VITE_*` | Baked into the web image at build time: changing one means rebuilding `web`. |

## Growing

- **More API instances** on the same machine: add `api-3` to the compose file and to
  `API_UPSTREAMS`. Each holds up to `DATABASE_POOL_MAX` database connections; keep the
  total under PostgreSQL's `max_connections` (100 by default).
- **More machines:** managed PostgreSQL, `MEDIA_STORAGE=s3`, and the web server
  balancing across machines. Nothing in the code assumes one machine.
- The per-route request limits are counted per instance, in memory. The limits that
  guard against abuse (failed sign-ins, codes, outgoing messages) are in the database
  and hold across instances.
- Run timed jobs on some instances only with `RUN_JOBS=false` on the others, if job
  work ever competes with request handling.

## What was and was not tested

| What | How far it was taken |
| --- | --- |
| The server | 520+ automated tests against a real PostgreSQL; every protection added was switched off in turn to prove a test notices. |
| Load | `npm run loadtest` in `api/`: 2,000 live connections watching one auction, 50 bids a second for 30 seconds, generator and server on one desktop. 95% of bids answered within 45 ms and seen by every watcher within 56 ms; no errors; the database held exactly the accepted bids. One machine, one auction, a local database: a floor, not a capacity figure. Not tested: many auctions at once, a remote database, mobile networks. |
| The images and this compose file | **Never built or run.** The machine they were written on has no Docker. CI builds both images, validates the compose file, and starts the API image against a database, on the first push. Expect small fixes. |
| Caddy configuration | **Never run**, including the link-preview rule and the content security policy. Check the browser console on the first deploy: a policy that is too strict shows there. |
| Backup and restore scripts | Syntax-checked only. Run the drill on the first day. |
| S3 storage | Tested against a stand-in bucket, not a real provider. |
| Turnstile | The server side is tested with a stand-in for Cloudflare; the widget was not exercised with real keys. |
| Security | An internal review of the code by two independent passes, findings fixed (see `docs/security-review.md`). **No external penetration test.** Have one done before real money moves. |

## Still open

Not deployment work, but nothing goes live without them:

- A real **payment provider** (deposit holds and fee charges) and an **invoicing
  provider** (tax invoices). Until then deposits and fees stay off.
- The **lawyer's review**: terms, privacy policy, whether keeping a deposit as a
  cancellation fee and brokering vehicle sales need a licence (`docs/legal-review.md`).
- The **accountant's** answer on VAT for a kept deposit.
- An **accessibility audit** by an external expert, and the accessibility
  coordinator's details on the statement page.
- A native speaker's pass over the Hebrew and Arabic texts.

## Launch checklist

- [ ] Old credentials rotated and revoked.
- [ ] `deploy/.env` filled in, readable by root only, copied to a password manager.
- [ ] CI green, including the image builds.
- [ ] `/health` answers through the public address; an uptime monitor watches it.
- [ ] Registration works end to end with a real email and a real phone.
- [ ] First administrator: two-step sign-in on, recovery codes stored, then promoted.
- [ ] Browser console clean on the home page, an auction page and the sign-in page.
- [ ] A shared auction link shows a preview in WhatsApp.
- [ ] Backup cron installed; the restore drill passed once.
- [ ] Cloudflare in front, origin ports closed to everyone else, Turnstile keys set.
- [ ] Legal pages approved (`VITE_LEGAL_REVIEWED=true`), operator details filled in.
- [ ] Closed pilot with the contracted dealers before opening registration to all.
