# market-auction API

The production server: TypeScript, Fastify and PostgreSQL. It replaces `server/`
(Express + MongoDB), which the client no longer talks to: everything the client calls
is served from here.

## Run locally

Without Docker (uses the PostgreSQL bundled with the `embedded-postgres` dev dependency):

```bash
cd api
npm install
npm run dev:local             # http://localhost:5002/health
```

That starts a local PostgreSQL with its data in the OS temp directory (kept between
runs), applies the migrations, inserts demo accounts and auctions into an empty
database, and starts the API on this machine only. The demo sign-in details are in
`scripts/seed.ts`. `npm run dev:local -- --reset` wipes the local database;
`-- --stop` stops the database server.

To point the client at it: `cd client && npm run start:api` (reads `client/.env.newapi`).

With Docker:

```bash
docker compose up -d postgres # from the repo root (the Redis service there is not used yet)
cd api
cp .env.example .env
npm install
npm run db:migrate
npm run db:seed               # optional demo data
npm run dev
```

## Commands

| Command                              | What it does                                            |
| ------------------------------------ | ------------------------------------------------------- |
| `npm run dev`                        | Start with reload                                       |
| `npm run dev:local`                  | Same, with a bundled PostgreSQL and demo data           |
| `npm test`                           | Run the tests against a real PostgreSQL                 |
| `npm run typecheck` / `npm run lint` | Static checks                                           |
| `npm run db:generate`                | Create a migration after editing `src/db/schema.ts`     |
| `npm run db:migrate`                 | Apply pending migrations to `DATABASE_URL`              |
| `npm run db:seed`                    | Insert demo data into an empty database (never prod)    |
| `npm run build` / `npm start`        | Bundle to `dist/` and run it                            |
| `npm run db:migrate:prod`            | Apply migrations from the bundle (what the image runs)  |
| `npm run loadtest`                   | After a build: many watchers and bidders on one auction |

## Tests

`npm test` needs no setup. It starts a private PostgreSQL from the `embedded-postgres`
package, with data in the OS temp directory, and removes it afterwards. To use a server
you already run, set `TEST_DATABASE_URL` (CI does this).

## Layout

- `src/db/schema.ts`: tables. Money is integer agorot in `*_agorot` columns.
- `src/http/security.ts`: session cookie, request-forgery check, maintenance switch, role guards.
- `src/modules/auth/`: registration, sign-in, codes, sessions, message pacing.
- `src/modules/account/`: email, password, phone and language changes.
- `src/modules/bids/`: `placeBid.ts` is the bid transaction, including automatic
  bidding; `buyNow.ts` buys outright; `eligibility.ts` holds the rules both share.
- `src/modules/auctions/`: `lifecycle.ts` opens and closes auctions; `service.ts` lists,
  shows, creates, cancels; `query.ts` builds the list filters; `present.ts` decides what
  each caller may see.
- `src/modules/cars/`: listings created from a registry-verified plate.
- `src/modules/catalog/`: policy numbers, categories, the plate lookup route.
- `src/modules/me/`: the signed-in user's watchlist, bids, purchases, sales, notifications.
- `src/services/plateRegistry.ts`: vehicle lookup at data.gov.il. `media.ts`: which image
  references may be stored and how they resolve. `audit.ts`: the admin action log.
- `src/modules/risk/`: the risk engine. `rules.ts` is what it looks for, `score.ts` what
  that does to an account, `traces.ts` where accounts were seen from, `engine.ts` runs
  it, `routes.ts` is the administrators' review queue.
- `src/modules/money/`: deposits, fees and the deal after an auction. `settings.ts` is
  the fee schedule, `cards.ts` the cards on file, `holds.ts` the bidding deposit,
  `fees.ts` what is owed and collecting it, `deals.ts` the deal and how it ends,
  `openDeal.ts` opens one when an auction is sold, `routes.ts` the routes.
- `src/services/payments.ts`: the payment provider as the server sees it, and the
  stand-in used until a real one is chosen.
- `src/modules/media/`: uploaded files. `uploads.ts` checks, cleans, stores and records
  them and makes the links to private ones; `routes.ts` is the upload route, the two
  routes that serve files, and the profile picture.
- `src/services/storage.ts`: where the bytes are kept (a folder, an S3-compatible
  bucket, memory for tests). `images.ts`: telling what a file is and re-encoding photos.
- `src/modules/messages/`: the conversation between the two sides of a deal.
- `src/modules/tickets/`: support tickets, for users and for administrators.
- `src/modules/admin/`: the dashboard: figures, accounts, suspending and pausing, logs,
  switches.
- `src/modules/verification/`: checking who a seller is, and dealer accounts.
- `src/modules/money/subscriptions.ts`: dealer plans.
- `src/modules/notifications/`: emails and texts about auctions and deals. `queue.ts`
  decides who is told what and sends it; `texts.ts` is the wording.
- `src/services/apiLog.ts`: the log of calls to outside services.
- `src/modules/public/`: what anyone can open: the fee schedule, dealers' pages, link
  previews and the sitemap.
- `src/realtime/`: live updates. `events.ts` decides who is told what; `outboxPublisher.ts`
  forwards recorded events; `sockets.ts` is the websocket server; `presence.ts` counts
  viewers; `index.ts` wires them to PostgreSQL's LISTEN/NOTIFY.
- `src/jobs/scheduler.ts`: timed work inside the API process (opening and closing
  auctions on time, settling deals and fees, cleanup).
- `scripts/`: local development only (bundled PostgreSQL, demo data).
- `drizzle/`: SQL migrations. Generated ones come from the schema; hand-written ones
  (triggers, seed rows) are created with `npx drizzle-kit generate --custom`.
- `../shared/src`: rules and enums the client uses too. Imported as `@shared`.
  `moneyPolicy.ts` has the deposit and commission arithmetic.

`shared/` has no dependencies and is imported by path instead of being installed. The
repo lives on an exFAT drive, which cannot hold the links npm and pnpm workspaces rely on.

## Auctions and bidding

Routes (prices on the wire are whole shekels; ids are UUIDs, also sent as `_id`):

| Route                                                                  | Who              |
| ---------------------------------------------------------------------- | ---------------- |
| `GET /api/policy`, `GET /api/categories`                               | anyone           |
| `POST /api/integration/plate/verify`                                   | anyone (10/min)  |
| `GET /api/auctions`, `GET /api/auctions/:id`                           | anyone           |
| `POST /api/cars`, `POST /api/auctions`                                 | verified, active |
| `PUT /api/cars/:id`, `DELETE /api/cars/:id`                            | owner or admin   |
| `POST /api/auctions/:id/cancel`                                        | seller or admin  |
| `POST /api/bids`, `POST /api/auctions/:id/buy-now`                     | verified, active |
| `DELETE /api/auctions/:id`, category writes                            | admin            |
| `/api/me/watchlist`, `/bids`, `/purchases`, `/sales`, `/notifications` | signed in        |

**Automatic bidding.** `POST /api/bids` takes `amount`, `maxAmount`, or both. `maxAmount`
is the most the bidder will pay and is never shown to anyone else. When another bidder
bids below it, the system answers for its owner in the same transaction: the higher
maximum leads, at one increment above the other (or at its own maximum if that is
lower); on equal maximums the earlier one keeps the lead. The response says whether
the caller is `leading`. The current leader cannot bid again but can send `maxAmount`
alone to change their maximum; nothing is bid and the price does not move.

**Reserve price.** Optional and secret. Bidders see `hasReserve` and `reserveMet`, the
seller also sees `reservePrice`. An auction that ends below it ends unsold.

**Buy now.** Optional. `POST /api/auctions/:id/buy-now` ends the auction at that price,
as long as bidding has not already reached it. Same eligibility rules as a bid.

**Closing.** A job in the API process opens and closes auctions under the same row
lock a bid takes. After each run it asks the database when the next auction is due and
sleeps until exactly then (never longer than a second), so an auction closes at its end
time. No queue is involved: the database is the schedule, and every instance may run
the job.

### Differences from the old server, on purpose

- A seller cannot cancel an auction that has bids, even inside the first hour. It takes
  an administrator.
- An administrator can delete an auction only if nobody bid on it; otherwise it is
  cancelled and its records stay.
- Removing a car marks it removed instead of erasing it; its finished auctions keep
  pointing at it.
- The make, model, year, colour, fuel and VIN on a listing come from the vehicle
  registry. The seller's form only fills what the registry does not know.
- Listing images must be files the seller uploaded, or the app's own paths
  (`/demo-cars/...`). Links to other sites are refused.
- `winnerUserId` is sent only to the seller, the winner and administrators; everyone
  else gets `hasWinner`.
- A bidder's public label is derived per auction, so the same bidder cannot be followed
  from one auction to another.
- Searching by lot needs `#` or `lot` in front (`#646b2b`). Bare digits search the cars,
  so a plate number or a year finds cars again.
- There is no 409 "another bid was just placed" any more. Bids on one auction run one
  after another, and one that is no longer high enough gets 400 `BID_TOO_LOW` with
  `minimumBid`.

## Risk engine

It guards against shill bidding: a seller, or someone close to them, bidding on the
seller's own car to push the price up. A job looks at every auction that gained bids or
closed since it last looked (within about five seconds) and records what the rules find
as signals for an administrator.

| Signal                       | What it means                                                  | Weight            |
| ---------------------------- | -------------------------------------------------------------- | ----------------- |
| `SELLER_BIDDER_LINK`         | a bidder uses the seller's device / the seller's address       | CRITICAL / MEDIUM |
| `LINKED_BIDDERS`             | two bidders on one auction use one device                      | HIGH              |
| `SHILL_BIDDING_RISK`         | bid on 5+ of one seller's auctions, 80%+ of all, never won     | MEDIUM            |
| `MANY_ACCOUNTS_ONE_DEVICE`   | three or more accounts on one device                           | MEDIUM            |
| `SUSPICIOUS_BIDDING_PATTERN` | two bidders hold 80%+ of 10+ bids, or traded the lead 8+ times | LOW               |

**Score.** LOW 10, MEDIUM 20, HIGH 40, CRITICAL 80. An account's score adds up the kinds
of open or confirmed signal against it, each kind once at its heaviest: ten bidding
contests are not ten times as suspicious as one. From 40 the account becomes `LIMITED`,
from 80 `UNDER_REVIEW`; both can sign in and browse but not bid or list, and their
automatic maximums stop bidding. The engine never bans, never touches an account an
administrator suspended or banned, and lifts only restrictions it applied itself
(`status_reason = RISK_ENGINE`) once the signals behind them are dismissed. Its
decisions are in the admin audit log as `risk_status_changed`, with no actor.

**Where accounts are seen from.** `account_traces` keeps, per account, the addresses it
connected from and the device ids its browser sent (`X-Device-Id`, a random id the
client keeps in `localStorage`), from sign-ins and from every bid attempt. Private and
local addresses are ignored, IPv6 is compared by /64, and an address shared by more than
8 accounts (a mobile network, a campus) links nobody. A device id is easy to reset, so
this catches the careless, not the determined; the deposit in the payments phase is the
real deterrent. Traces not seen again for 180 days are deleted. These are personal data:
the privacy policy has to say they are collected and why.

**Review.** Under `/api/admin/fraud`, administrators only:

| Route                       | What it does                                                           |
| --------------------------- | ---------------------------------------------------------------------- |
| `GET /signals?status=OPEN`  | the queue, most serious first, with the accounts and the auction       |
| `POST /signals/:id/resolve` | `{ decision: CONFIRMED / DISMISSED / OPEN, note }`                     |
| `GET /users/:id`            | one account: signals, activity, accounts sharing its device or address |
| `POST /users/:id/status`    | `{ action: MARK_SAFE / LIMIT / UNDER_REVIEW / SUSPEND / BAN, note }`   |

A dismissed finding is not raised again. `MARK_SAFE` dismisses the account's open
signals and frees everyone they held; `BAN` also signs the account out everywhere.

**Bids far above the price.** A bid or automatic maximum more than 3 times the current
price and more than 10,000 above it is answered with 409 `LARGE_BID_UNCONFIRMED` until it
is sent again with `confirmLarge: true`. It is nearly always an extra zero, and a bid
cannot be taken back.

## Who a seller is

A private seller can send in an identity document, a dealer their trade licence and
what they trade as (`POST /api/verification`, with documents uploaded first). An
administrator looks at them (`GET /api/admin/verification`) and decides
(`POST /api/admin/verification/:id/decide`). Approving an identity marks the account;
approving a dealer also makes the account a `dealer` and records what it trades as,
which is shown on that dealer's auctions.

`PUT /api/admin/verification/settings { sellerIdentityRequired }` decides whether a
private seller must be approved before listing a car. It is off by default, and cannot
be switched on while uploads are off. Dealers and administrators are never asked.

The documents are deleted thirty days after the decision; the decision stays. These
are the most sensitive data the marketplace holds: the privacy policy has to name
them, why they are collected and how long they are kept.

Not built: a photo of the vehicle licence checked before each listing goes up. The
registry lookup already proves the car exists and what it is; proving that the seller
is its owner would need a review step before every auction opens.

## Money and the deal after an auction

The price of a car never passes through the marketplace: the buyer pays the seller
directly when ownership is transferred. The marketplace blocks a deposit on a bidder's
card, and charges its own fees. That is the whole of its part in the money.

**Switched off by default.** `system_config.settings.money.enabled` decides whether
deposits and fees apply. Off (the default, and how every earlier test runs): bidding
needs no deposit, listing needs no card, nothing is charged; deals still open and are
confirmed. An administrator switches it on with `PUT /api/admin/money/settings`, which
refuses while no payment provider is configured. The server logs which way it is at
start.

**The payment provider** is behind one interface (`src/services/payments.ts`): save a
card, block an amount, take from a blocked amount, let it go, charge. `PAYMENT_PROVIDER`
picks it: `none`, or `sandbox`, a stand-in that approves and refuses by test card number
and is refused in production. A real provider (Cardcom, Tranzila, PayPlus, Hyp) is one
new implementation of that interface. Card numbers never reach this server: the browser
gives the card to the provider's page and gets a one-time token; with the stand-in,
`POST /api/payments/sandbox/tokenize` plays that page and accepts test numbers only.
Every request that blocks or moves money carries our own id for it, so a request
repeated after a crash or a timeout does not charge twice.

**Deposit.** With fees on, a bid (or a buy-now) is answered 402 `DEPOSIT_REQUIRED`,
with the amount, until the bidder has put one down for that auction with
`POST /api/auctions/:id/deposit`. The amount follows the car's price at that moment, by
tiers. The provider is never called while an auction row is locked: the deposit is a
step of its own before the bid, and the bid transaction only looks for the row. When an
auction ends, a job lets every deposit go except the winner's.

**The deal.** Marking an auction sold opens a deal in the same transaction: seller,
buyer, price, a deadline (7 days). In the deal room each side sees how to reach the
other and can:

| Action                    | Effect                                                                   |
| ------------------------- | ------------------------------------------------------------------------ |
| `POST /deals/:id/confirm` | "the car changed hands"; the deal completes when both sides have said so |
| `POST /deals/:id/cancel`  | back out: costs that side a cancellation fee and a strike                |
| `POST /deals/:id/report`  | the other side is not going through with it: an administrator decides    |
| `POST /deals/:id/accept`  | second chance only: the next bidder takes the car at their own bid       |
| `POST /deals/:id/decline` | second chance only: no, at no cost                                       |

At the deadline, one confirmation is enough (the silent side had the whole period to
object) and none means the deal lapses with nobody charged. A reported deal has no
deadline; administrators settle it under `/api/admin/deals` as completed, buyer at
fault, seller at fault, or nobody's fault.

**Second chance.** When the buyer is the one who backed out, the highest bidder who has
not had a deal on that auction is offered the car at their own highest bid, for 48
hours, provided it meets the reserve and the car was not bought outright. Taking it
blocks a new deposit. If nobody takes it the auction is shown as ended, without a
winner, and the car can be listed again.

**Fees**, all changeable in the settings; amounts include VAT:

| Fee                 | Default                                                 | Collected from             |
| ------------------- | ------------------------------------------------------- | -------------------------- |
| Buyer commission    | 1.5% of the price, 250 to 3,000                         | the deposit, then the card |
| Seller commission   | 1% of the price, 150 to 2,000                           | the seller's card          |
| Buyer cancellation  | the buyer's deposit                                     | the deposit                |
| Seller cancellation | the deposit amount of a car at that price               | the seller's card          |
| Featured listing    | 99, shown ahead of the others while the auction runs    | the seller's card, at once |
| Deposit             | 500 / 1,000 / 2,500 / 5,000 by price (20k / 50k / 150k) | blocked, not charged       |

A fee is written in the transaction of the event that causes it and collected by a job
(`settlement`, every 10 seconds) that also runs the deal deadlines and lets finished
deposits go. A provider outage is retried with growing pauses; a refusal leaves the fee
`failed`, and an account with a failed fee cannot bid or list until it is paid
(`POST /api/payments/fees/:id/pay`). A paid fee gets a numbered receipt in `invoices`.
These are records for the user and the books, not tax invoices: those have to come from
an invoicing provider, whose document id has a column waiting (`external_ref`).

**Strikes.** Backing out, or being found at fault, is a strike. Two within a year put
the account `UNDER_REVIEW` (`status_reason = STRIKES`) until an administrator lifts it;
the risk engine never does.

**Dealer plans.** `dealerPlans` in the fee schedule lists the plans a verified dealer
can take (`POST /api/payments/subscription { planId }`): a fee per 30 days for a lower
seller commission and a few featured listings. A period is billed when it starts, as a
fee like any other. While that fee is unpaid the plan gives nothing; at the end of a
period a plan that was stopped ends, one that was not paid for lapses, and the rest
renew. The default plan and its numbers are placeholders.

**Papers.** Either side can put files in the deal room
(`POST /api/deals/:id/documents`), such as the proof that ownership was transferred.
Both sides and the administrators can open them; whoever added one can take it back
while the sale is open.

Not built: a sale memorandum generated for the two sides to sign (its wording is the
lawyer's to write). The J5 authorisation a real provider gives
has a limited life; a deposit that lapsed is handled (the card is charged instead) but
renewing it is the adapter's job. Whether VAT applies to a kept deposit is a question
for the accountant.

## Public pages

Beside the auctions themselves, anyone can read:

| Route                     | What it is                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/fees`           | the fee schedule, for the "how it works" page                                          |
| `GET /api/dealers/:id`    | a verified dealer: what they trade as, since when, completed sales, and their auctions |
| `GET /share/auctions/:id` | the link preview of an auction (Open Graph tags); a person is sent on to the page      |
| `GET /sitemap.xml`        | the fixed pages, running and coming auctions, dealers' pages                           |

An auction card and page say about the seller only what helps a buyer decide: a
dealer's trading name (never the registration numbers), whether an administrator
checked the seller's identity, how many sales they completed here, and since when they
have an account. A dealer's page exists only while the account is a dealer in good
standing.

The client is a single-page app, so a messaging app that fetches an auction's address
sees no picture and no price. The address to share is therefore `/share/auctions/:id`
on this server (`?lang=en|he|ar`, Hebrew by default): it answers with the title, the
price as it stands, and the car's first photo, and redirects a person to the page. In
production the web server in front can send crawlers that ask for `/auctions/:id` here
as well; that is deployment work.

## Uploaded files

`POST /api/media/upload?purpose=...` takes the file as the body of the request (not
JSON, not a form). What the file is, is decided by its first bytes: JPEG, PNG and WebP
are accepted everywhere, PDF for documents. A photo is decoded and written again as
WebP, turned the right way up, scaled down, and without its metadata, so where it was
taken never leaves the uploader's phone. The key is made by the server.

| Purpose                 | Who can load it                                      |
| ----------------------- | ---------------------------------------------------- |
| `car_image`             | anyone (`/api/media/public/...`, cacheable for good) |
| profile picture         | anyone; set with `PUT /api/account/profile-picture`  |
| `ticket_attachment`     | the ticket's owner and administrators                |
| `verification_document` | its owner and administrators                         |
| `deal_document`         | the two sides of the deal and administrators         |

A private file has no address of its own. A response that its reader is allowed to see
carries a link to it (`/api/media/file/<id>?exp=...&sig=...`) that works for fifteen
minutes and needs no session, the way an `<img>` needs it to.

Every file is recorded in `uploads` with who sent it and what for, and a listing,
ticket, request or deal can only attach files its own sender uploaded for that
purpose. A file nothing refers to is deleted after a day; one user can have forty
waiting.

`MEDIA_STORAGE` picks where the bytes go: `none` (uploads answer 503), `disk` (a
folder; development or one instance with a volume) or `s3` (any S3-compatible bucket;
needed with more than one instance). `MEDIA_BASE_URL` is where browsers load files
from; a CDN in front of the bucket's `public/` folder can take the public ones.

## Messages

The buyer and the seller of a deal can write to each other (`/api/messages`, by
`dealId` or by `auctionId`). A conversation belongs to one deal: a seller whose first
buyer backed out has two, and neither buyer sees the other's. It opens with the deal,
stays open after the sale is completed, and can be read but not added to once a sale
fell through. An administrator can read a deal's conversation by its id, to settle a
dispute. The other side is told through the live connection (`me:message`) and, at
most once an hour per conversation, by email; neither carries the text.

## Tickets

`/api/tickets` for a user's own (open, list, read, reply), `/api/admin/tickets` for the
administrators (list, read, reply or leave a note for each other, set the status). The
kinds: wrong car details, fraud, a request to stop an auction, a request to remove a
car, and anything else. Only a car's seller can ask for the last two, and resolving
one does the thing, as the administrator, through the same rules as doing it by hand.

On purpose, unlike the old server: a sale that did not go through is reported on its
deal, not as a ticket (`POST /api/auctions/:id/reports/no-completion` reports the deal);
anyone can report wrong details, not just the owner; someone else's ticket answers 404,
not 403; and a ticket can be opened about a finished auction.

## The administrators' dashboard

Under `/api/admin`: `stats`, `server-status`, `users` (list, change, remove),
`auctions` (list, suspend, pause all, resume all), `logs/audit`, `logs/api`, `config`,
beside the risk queue, the deals, the fee schedule, tickets and verification.

- **Time is given back.** While an auction is suspended, or the whole marketplace is
  paused, nobody can bid. When it resumes, every auction that was running gets that
  much time added to its end.
- **Removing an account** keeps its bids, sales and fees and wipes what says who the
  person was (name, email, phone, password, picture, cards, sessions). It is refused
  while the account has open auctions, bids on open auctions, a sale in progress or
  fees not settled.
- **Administrators do not restrict each other**, or themselves.
- **The settings screen cannot change the fee schedule** or the verification switch;
  those have their own validated routes.
- The log of outside calls says which service was called and whether it worked, never
  what was sent.

## Emails and texts

A job reads the recorded events and queues who should be told (`notifications`), and
sends what is due. Email: outbid (at most one per auction per half hour), won, sold,
ended unsold, offered the car, the next bidder accepted, a problem was reported, sale
completed, sale fell through, a new message (one per conversation per hour), an answer
on a ticket, a verification decision. A text as well for the two that start a clock:
winning, and being offered a car. Each is in the reader's language and carries one
link.

Nothing is said twice (each has a key saying what it is about), nothing is sent to an
address that was not confirmed, a banned or removed account, or a user who turned the
channel off (`PUT /api/account/preferences { emailNotifications, smsNotifications }`);
codes for signing in are sent regardless. A failed send is tried again with growing
pauses, six times. Events older than six hours are not announced.

## Live updates

Browsers hold a websocket (Socket.IO, same port, path `/socket.io`) and are told what
changed instead of asking every few seconds. They only listen: a bid is still
`POST /api/bids`.

| Room           | Who is in it                          | Messages                                                               |
| -------------- | ------------------------------------- | ---------------------------------------------------------------------- |
| `auction:<id>` | pages showing that auction (`watch`)  | `auction:bid`, `auction:state`, `auction:viewers`                      |
| `auctions`     | pages listing auctions (`list:watch`) | `list:update`, `list:new`                                              |
| `user:<id>`    | the signed-in user's connections      | `me:activity`, `me:deal`, `me:message`, `me:ticket`, `me:verification` |

Every message carries `serverTime`, and the server greets each connection with `hello`
(`serverTime`, `signedIn`); the client runs its countdowns on that clock.

**How an event travels.** Each change writes an outbox row in its own transaction. A
trigger notifies `outbox_new` on commit; one instance (advisory lock) turns the pending
rows into messages and notifies `realtime`; every instance listens and tells its own
browsers. Everything goes through PostgreSQL, so several instances need no Redis and no
sticky sessions. Pending rows are also looked for every 2 seconds in case a notification
was missed, and published rows are deleted after 7 days.

**What is public.** The auction and list rooms never receive an account id, a name or
anyone's maximum: bids carry the per-auction bidder label only. What concerns one person
goes to that person's room, and says only which auction and what kind of thing happened;
the page then fetches the details over HTTP with its cookie.

**Who may connect.** Anyone, as a visitor. A connection is signed in when the handshake
carries the session cookie and an `Origin` listed in `CLIENT_URL`; other origins are
refused, and a cookie without an `Origin` is ignored. Open connections have their
session checked again every 30 seconds, so signing out, a password change or a ban ends
them within that time. Limits: `SOCKET_MAX_PER_ADDRESS` connections per address (60),
30 watched auctions and 40 requests per 10 seconds per connection, 4 KB per request.

**When things break.** If the connection the events arrive on drops, the driver reopens
it and the browsers get `resync`, which makes them load their data again. A browser
that reconnects re-joins its rooms and reloads. A browser that cannot hold a websocket
at all falls back to refreshing over HTTP on a timer.

**Viewer count.** Each instance announces how many connections it has per auction on a
`presence` channel and repeats it every 15 seconds; the total is the sum of the
announcements under 45 seconds old. It counts connections, so two tabs count twice.

## Load test

`npm run build && npm run loadtest` starts a private PostgreSQL and the built server as
its own process, opens `SOCKETS` live connections watching one auction, and sends
`RATE` bids a second for `SECONDS` seconds from `BIDDERS` accounts. It reports how long
a bid took to be answered and to reach the watchers, and fails if the database does not
hold exactly the accepted bids. Defaults: 2,000 connections, 50 bids a second, 30
seconds. The generator shares the machine with the server, so the figures are a floor.

## Sign-in and sessions

Signing in sets an httpOnly cookie holding a random token; the database stores only
its hash. There is no token in any response body and nothing for the client to keep in
`localStorage`. Sessions end after 7 days unused or 30 days in total, and at once on
sign-out, password change, password reset or email change.

Because the browser sends the cookie by itself, every POST/PUT/PATCH/DELETE must carry
an `Origin` header listed in `CLIENT_URL`; anything else is refused with 403. The
client must call the API with `withCredentials: true`.

In development, with no SendGrid or Twilio keys, emails and SMS are not sent: the text,
including the code, is written to the server log.

### Finishing a registration

Verification codes arrive by email and SMS, where anyone who typed the address can make
them arrive. So a code alone finishes nothing: the browser that registered gets a
second httpOnly cookie (`ma_session_reg`), and `verify-email`, `verify-phone` and the
two resend routes only act for the browser holding it. Anyone else gets the answer a
wrong code gets. Signing in with the password on an unfinished account is refused, but
hands that browser the cookie, so a registration can be finished on another device.

An address whose email was never confirmed belongs to nobody: registering it again
starts over with the new password and phone, and the earlier browser's cookie stops
working.

### Two-step sign-in

`POST /api/account/2fa/setup` (password) returns a key and an `otpauth://` address for
an authenticator app; `POST /api/account/2fa/enable` (a code) turns it on, returns
eight recovery codes once, and ends the account's other sessions. From then on a
correct password, or a code sent to the phone, answers
`{ requiresTwoFactor: true, challenge }` and no session; `POST /api/auth/2fa/verify`
with the challenge (valid five minutes) and a code starts it. A code works once; a
recovery code stands in for the app, once.

Administrators must have it where `ADMIN_2FA_REQUIRED` is on (production: always). An
administrator without it is treated as an ordinary user on every route
(`TWO_FACTOR_REQUIRED` on the administrators' ones), `GET /api/auth/me` adds
`twoFactorRequired: true`, nobody is promoted to administrator without it, and an
administrator cannot turn it off. The key is stored sealed with `AUTH_SECRET`.

### The bot check and the terms

With `TURNSTILE_SECRET_KEY` set, `register`, `login`, `phone/request` and
`password/forgot` need `captchaToken` from the Cloudflare Turnstile widget
(`CAPTCHA_FAILED` otherwise). If Cloudflare itself cannot be reached the request is let
through: the limits below still apply. `GET /api/policy` tells the client whether to
show the widget (`captchaRequired`) and which terms are current (`termsVersion`).

`register` needs `acceptTerms: true`; the account records when, and which version
(`TERMS_VERSION`).

Text messages go to Israeli numbers (`+972`) only; any other number is a validation
error. The list is `ALLOWED_PHONE_PREFIXES` in `shared/src/authPolicy.ts`.

### What the client has to change when it moves to this server

- Send `withCredentials: true`; drop the `Authorization` header and the stored token.
- Sign-in, verification and email/password change answer with `{ user }` and a cookie,
  no `token`.
- `GET /api/auth/me` answers `{ user: null }` when signed out (200, not 401).
- New: `POST /api/auth/logout` and `POST /api/auth/logout-all`.
- `POST /api/account/phone/request` now needs `currentPassword`.
- Phone numbers may be sent the way people write them (`050-123-4567`).
- `POST /api/bids` accepts an `Idempotency-Key` header; a retry returns the first
  result with `replayed: true`.
- `POST /api/bids` also accepts `maxAmount`; `POST /api/auctions/:id/buy-now` is new.
- `POST /api/bids` may answer 409 `LARGE_BID_UNCONFIRMED`: ask the bidder, then resend
  with `confirmLarge: true`.
- Send `X-Device-Id` (a random id kept in the browser) with requests that change
  something, sign-in included.
- Live updates: open a Socket.IO connection to the API's origin with `withCredentials`
  and `transports: ['websocket']` (the client reads the address from `VITE_SOCKET_URL`).
  Without it the pages keep polling.
- Money and deals: `GET /api/payments`, `/api/payments/methods`, `/api/deals`,
  `POST /api/auctions/:id/deposit` and `/feature`. `GET /api/auctions/:id` now also
  answers `deposit: { required, amount, held }`, `deal` and `featureFee`; cards carry
  `featured`. A bid may answer 402 `DEPOSIT_REQUIRED` with `deposit`, and listing 402
  `PAYMENT_METHOD_REQUIRED` or 403 `OUTSTANDING_FEES`. The live connection sends
  `me:deal` to the two sides of a deal.
- Uploads send the file itself as the request body (`Content-Type` of the file), with
  `?purpose=`; the profile picture is `PUT /api/account/profile-picture` the same way.
- The signed-in user carries `profilePicture` (an address or null) and
  `identityVerified`.

### Limits

| What                      | Limit                                                                              | Where it is counted  |
| ------------------------- | ---------------------------------------------------------------------------------- | -------------------- |
| Wrong codes               | 5 per code; 10 per account and purpose, then 15 minutes                            | PostgreSQL           |
| Failed sign-ins           | 5 per account and address, 50 per account, then 15 minutes                         | PostgreSQL           |
| Wrong two-step codes      | 5 per account, then 15 minutes                                                     | PostgreSQL           |
| A new reset code          | one per minute; asking again keeps the code already sent                           | PostgreSQL           |
| Messages to one recipient | at once, 2, 5, 10 minutes, then hourly                                             | PostgreSQL           |
| All SMS / all email       | 30 / 120 per minute                                                                | PostgreSQL           |
| Requests per route        | e.g. 30 sign-ins, 30 bids per minute                                               | memory, per instance |
| Websockets                | 60 connections per address; 40 requests per connection and 180 per address in 10 s | memory, per instance |

An address is an IPv4 address or an IPv6 /64: one home connection is one address,
however many addresses its devices take. An attempt is counted before the password or
code is looked at and given back when it was right, so simultaneous guesses cannot get
more tries than the limit.

The per-route counters are per instance: with N instances a caller gets up to N times
the figure. The limits that guard against abuse are the PostgreSQL ones. A shared store
(Redis) is the fix if the per-route ones ever need to be exact.
