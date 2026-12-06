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
  queue.
- **Admin panel.** Users, auctions, support tickets and an audit log of admin actions.
- **Three languages.** English, Hebrew and Arabic, including right-to-left layouts.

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

The suite has more than 500 test cases across 31 files. It starts its own PostgreSQL
and removes it afterwards, so it needs no setup. It covers bidding and automatic
bidding, the auction lifecycle, authentication and sessions, deposits and fees, and
the risk rules.

## Project layout

```
market-auction/
├── api/      TypeScript + Fastify + PostgreSQL server (the one the client uses)
├── client/   React + Vite frontend
├── shared/   Rules used by both the client and the API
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
