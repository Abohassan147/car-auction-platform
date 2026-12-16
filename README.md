# Market Auction

[![CI](https://github.com/Abohassan147/car-auction-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/Abohassan147/car-auction-platform/actions/workflows/ci.yml)

A platform for selling cars through live, timed auctions. A seller lists a car whose
details are verified against the Israeli government vehicle registry by plate number,
then opens an auction. Signed-in users bid in real time, and the server closes each
auction on time, picks the winner and opens the deal between buyer and seller.

## Demo

[![Market Auction: a bid being placed on a live auction](docs/demo.jpg)](docs/demo.mp4)

A 29-second recording of the app running locally on seeded demo data: browsing live auctions, placing a bid, being
outbid in real time by a second demo buyer, and the Arabic interface. [Watch the recording](docs/demo.mp4) or read
the [case study](https://mohamad-slemany.pages.dev/work/car-auction).

## Screens

| Home | A live auction |
| --- | --- |
| ![The home page, with the featured live auction](docs/screens/home.jpg) | ![An auction page with the live price and the bid form](docs/screens/auction.jpg) |

![The sign-in page](docs/screens/sign-in.jpg)

Taken from the app running locally on seeded demo data. The car photographs in the demo
listings were generated for the project; see `client/public/demo-cars/CREDITS.md`.

## Architecture

```mermaid
flowchart LR
  C["React client<br/>Vite, Tailwind, i18next"]
  subgraph API["API instances: Fastify, TypeScript"]
    R["REST routes<br/>Zod validation"]
    S["Socket.IO gateway"]
    J["Timed jobs<br/>each under a database lock"]
  end
  DB[("PostgreSQL<br/>Drizzle ORM, SQL migrations")]
  M[("Media<br/>local disk or S3")]
  X["data.gov.il<br/>vehicle registry"]
  N["Email and SMS providers"]
  C -- HTTPS --> R
  C <-- websocket --> S
  R --> DB
  J --> DB
  DB -- notifications --> S
  R --> M
  R --> X
  J --> N
```

Any number of API instances can run behind one address. They share nothing but the database: a bid is one
transaction, and the notification that tells every watcher about it travels through PostgreSQL as well.

## What it does

- **Live bidding.** Bids reach every watcher over WebSockets, with automatic bidding
  up to a limit and a buy-now price.
- **Verified listings.** Car details come from the data.gov.il registry by plate
  number, not from what the seller types.
- **Auction lifecycle.** Timed jobs open and close auctions, settle fees and send
  emails. Each job takes its work under a database lock, so two servers never do it
  twice.
- **Deposits and fees.** A bidding deposit, a fee schedule, and the deal that follows
  a sold auction.
- **Accounts and security.** Email and phone verification, session cookies with a
  request-forgery check, Argon2 password hashing, rate limits, and account lockout.
- **Risk engine.** Rules that score suspicious accounts and feed an admin review
  queue. Accounts are linked by shared devices and addresses, and by the same business
  number or identity number given on two accounts; an auction where the seller and a
  bidder turn out to be linked is stopped until an administrator has looked.
- **Identity documents, read on the server.** A seller photographs their document with
  a guided camera that waits until the phone is level, the document fills the frame
  and the picture is sharp, well lit and still. The server levels the picture and reads
  the numbers with an OCR engine running in-process (the picture is never sent to a
  third party), and accepts an identity number only when its check digit fits.
- **Private data at rest.** Uploaded documents are sealed with AES-256-GCM before they
  reach the disk or the bucket, what was read from them is stored encrypted, and a
  daily job deletes what the privacy policy promises to delete.
- **Admin panel.** Users, auctions, support tickets and an audit log of admin actions.
- **Three languages.** English, Hebrew and Arabic, including right-to-left layouts.

## Identity documents and privacy

A seller proves who they are with a picture of an identity card or a trade licence.
That picture is the most sensitive thing the marketplace holds, so the whole path is
built around it.

| Too far: the frame is red | Everything right: the shutter releases | What the administrator sees |
| --- | --- | --- |
| ![The document camera asking the user to move closer](docs/screens/camera-too-far.jpg) | ![The document camera with every check passed](docs/screens/camera-ready.jpg) | ![An identity request with the number the server read](docs/screens/admin-reading.jpg) |

**Taking the picture.** The document camera works the way a banking app photographs a
cheque. It shows a frame to fit the document in and a level in the middle, both red
until the picture is good. Each camera frame is measured in the browser: is the phone
flat, does the document's edge sit on the frame, is the print sharp, is there enough
light, is a lamp reflected on it, is the hand still. The user is told the one thing to
fix ("Move closer", "Hold the phone flat"), and the shutter releases by itself after
everything has stayed right for a moment. The checks are plain arithmetic on pixels
(`client/src/components/scanner/frameChecks.js`) and are unit tested without a camera.

**Reading it.** The server levels the picture, turns it upright if it was sideways or
upside down, and reads the numbers with Tesseract running in the API process, with its
language data from `node_modules`. The picture is never sent to a third party. An
Israeli identity number is accepted only when its check digit fits, which catches any
single misread digit; a nine-digit number that does not check out is shown to the
administrator as a misread or a forgery rather than stored as if it were right
(`api/src/services/documentReader.ts`).

**Keeping it.**

- Uploaded documents are sealed with AES-256-GCM before they reach the disk or the
  bucket, and opened only when the API serves them to someone allowed to see them.
- What was read is stored encrypted, in the same row as the file, and is deleted with it.
- Two accounts that sent in the same identity number are linked by a keyed fingerprint
  (HMAC) of the number, so the number itself is never stored in the clear and cannot be
  read back from what links them.
- A daily job deletes the documents 30 days after the decision, device traces after 180
  days and closed support requests after three years, as the privacy policy says.

**What this is not.** The reader was exercised with drawn specimen cards and a simulated
camera. It has not been validated against real identity cards, and it is a help for the
administrator who decides, not a replacement for them.

## Stack

| Part       | Technology                                                        |
| ---------- | ----------------------------------------------------------------- |
| Client     | React, Vite, Tailwind CSS, React Router, i18next, Socket.IO client |
| API        | TypeScript, Fastify, Socket.IO, Zod                               |
| Database   | PostgreSQL 18 with Drizzle ORM and SQL migrations                 |
| Media      | Local disk or any S3-compatible bucket, images processed by sharp |
| Tests      | Vitest against a real PostgreSQL                                  |
| Deployment | Docker, Caddy (HTTPS), two API instances behind one address       |
| CI         | GitHub Actions: typecheck, lint, format check, tests, build, audit |

## Run it locally

You need Node.js 22 or newer. No database install is required: the API starts a
bundled PostgreSQL, applies the migrations and inserts demo data.

```bash
cd api
npm install
npm run dev:local        # API on http://localhost:5002
```

In a second terminal:

```bash
cd client
npm install
npm start                # client on http://localhost:3000
```

The demo accounts (a seller, two buyers and an admin) are listed in
[`api/scripts/seed.ts`](api/scripts/seed.ts). More options, including Docker, are in
[`api/README.md`](api/README.md).

## Tests

```bash
cd api
npm test
```

The suite has more than 580 test cases across 36 files. It starts its own PostgreSQL
and removes it afterwards, so it needs no setup. It covers bidding and automatic
bidding, the auction lifecycle, authentication and sessions, deposits and fees, the
risk rules, encryption of private files, data retention, and reading documents.

The client has its own unit tests (`cd client && npm test`), and `e2e/` holds
Playwright tests that drive a real browser against the real server on seeded data
(`cd e2e && npm test`).

## Project layout

```
market-auction/
├── api/      TypeScript + Fastify + PostgreSQL server (the one the client uses)
├── client/   React + Vite frontend
├── shared/   Rules used by both the client and the API
├── e2e/      Playwright tests that run the whole thing in a browser
├── deploy/   Docker Compose, Caddy and backup scripts for production
├── docs/     Deployment guide and security review
└── server/   The first version (Express + MongoDB), kept for reference
```

## Design notes

- **PostgreSQL is the only place state lives.** Live updates travel through it too,
  so the API scales to several instances with no Redis and no sticky sessions.
- **Money is stored as integers** (agorot), never as floating-point numbers.
- **A bid is one database transaction.** Checking eligibility, the deposit, the
  current price and automatic bids either all succeed or none do.
- **The first version used Express and MongoDB** with short polling. It was the
  diploma final project. The rebuild in `api/` replaced it to get transactions,
  real-time updates and a tested deployment path.

A load test on one desktop (2,000 live connections on one auction, 50 bids a second
for 30 seconds) answered 95% of bids within 45 ms with no errors. The details, and
what was not tested, are in [`docs/deploy.md`](docs/deploy.md).

## Documentation

- [`docs/deploy.md`](docs/deploy.md): deploying, backups and recovery
- [`docs/security-review.md`](docs/security-review.md): security review
- [`api/README.md`](api/README.md): API commands and module layout
