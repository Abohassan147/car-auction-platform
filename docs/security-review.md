# Security review, November 2026

What was looked at before launch, what was found, what was changed, and what was left
as it is on purpose.

## What this is, and what it is not

- **Is:** two independent read-throughs of the new server (`api/`), the shared rules
  (`shared/`) and the deployment files (`deploy/`), each done without seeing the
  other's notes, followed by fixes. Every fix has a test, and every protection was then
  switched off in turn to prove a test notices.
- **Is not:** a penetration test. Nobody attacked a running deployment, no scanner
  (OWASP ZAP or similar) was run, and the reviewers were automated, not an outside
  firm. The web server configuration and the container images have never been run
  (see `docs/deploy.md`). **Have an external test done before real money moves.**

The old server (`server/`) was not reviewed: it is not deployed.

## Found and fixed

| # | What was wrong | What an attacker could do | What changed |
| --- | --- | --- | --- |
| 1 | A password-reset code could be asked for again and again, each new code with five fresh guesses. | Guess a reset code for any account and take it over. | Asking again inside the cooldown keeps the code already sent. Wrong guesses are counted for the account across codes (10, then a 15-minute pause). |
| 2 | Anyone could register a stranger's email with their own password; the stranger's later code confirmed *that* account. | Own a verified account under someone else's address. | A registration is tied to the browser that started it (an httpOnly cookie); codes from any other browser are refused like wrong ones. Registering an unconfirmed address again starts over and discards the earlier password and phone. |
| 3 | Failed sign-ins were checked, then counted, in two steps. | Send many guesses at once and get them all compared before the lock closes. | The attempt is claimed in one database transaction before the password is looked at, and given back when it was right. Also applies to two-step codes and emailed/texted codes. An account-wide ceiling (50) stops guesses spread over many addresses. |
| 4 | Limits were kept per IP address; an IPv6 user has billions. | Get a fresh allowance for every guess. | An IPv6 /64 counts as one address, for sign-in locks, message limits, request limits and websockets. |
| 5 | Verification codes were texted to any country. | Run up the SMS bill with premium-rate foreign numbers. | Israeli numbers (`+972`) only. The bot check is required in production. |
| 6 | Upload routes read the whole body before checking who sent it. | Make the server buffer large bodies without an account. | Signed-out callers are refused before the body is read; a request that stalls is cut off after 60 seconds. |
| 7 | Every websocket "watch" request caused a database notification. | Flood the database from a few connections. | Presence announcements are batched (four a second at most); requests are budgeted per connection and per address. |
| 8 | An account promoted to administrator could enrol two-step sign-in afterwards, with the password alone. | With a stolen administrator password: enrol their own authenticator. | Nobody is promoted without two-step sign-in already on; an administrator cannot turn it off; the runbook promotes after enrolment. |
| 9 | A number typed at registration but never confirmed could ask for a sign-in code. | Sign in to an account by a phone its owner never proved. | Only confirmed numbers of fully verified accounts get a sign-in code. |
| 10 | Verification and resend routes answered differently for known and unknown addresses. | Find out who has an account. | One answer for all cases. |
| 11 | Production accepted the example secret, an `http://` site address, two-step sign-in switched off, and no bot check. | Depends on the mistake; all are deployment errors waiting to happen. | The server refuses to start with any of them. |
| 12 | Logs contained the signature of private-file links, and failed queries with the values sent (emails, phones, password hashes). | Read private documents or personal data from the logs. | Signatures and codes are cut from logged addresses; a logged error keeps the statement, constraint and code, never the values. |
| 13 | A websocket that closed before it finished connecting kept its place in the per-address count. | Lock a shared address (an office) out of live updates. | The place is given back on every close, once. |
| 14 | An auction page named the private seller to everyone. | Collect the names of private sellers. | The name is shown to the seller, the winner and administrators. A dealer's trading name stays public. |
| 15 | A seller could read a second-chance offer that was still unanswered, or was declined, and was told when one was declined. | Learn who else bid and pressure them outside the site. | The seller sees a deal once the buyer accepted it. |
| 16 | A listing could be edited while people were bidding on it. | Change the description or photos after bids came in. | Frozen from the first bid until the auction is over. Accounts under review cannot edit listings at all. |
| 17 | One administrator could change another's phone, and any user's phone could be removed. | Lock another administrator out; leave an account with no way to sign in. | Another administrator's name and phone cannot be edited; a phone can be corrected, not removed; a corrected number has to be confirmed by its owner, whose open sessions end. |

## Left as it is, knowingly

- **Registering a phone that is taken says so** (`PHONE_IN_USE`). Hiding it would leave
  a person unable to tell why no code arrives. It tells an attacker that a number has
  an account; the bot check and the request limits bound how fast.
- **A websocket may ask to watch an id that is not an auction.** It costs no database
  query and is bounded by the request budget.
- **Per-route request limits are per server instance**, in memory. The limits that
  matter against guessing and message flooding are in the database.
- **The bot check lets requests through when Cloudflare cannot be reached.** Otherwise
  a Cloudflare outage would close sign-in. The database limits still apply.
- **A code sent by SMS signs in on its own** for accounts without two-step sign-in.
  Someone who takes over a phone number (SIM swap) gets in. Two-step sign-in closes
  this and is available to everyone; it is only compulsory for administrators.
- **Two-step keys are sealed with `AUTH_SECRET`.** Whoever has both the database and
  that secret can produce codes. Changing the secret locks everyone's second step.
- **An email at a domain that cannot receive mail is accepted at registration** and
  simply never gets its code; the form says nothing either way, so as not to reveal
  which addresses exist.

## Not looked at

- The payment provider and invoicing integrations: they do not exist yet. Review them
  when they do; they will hold the only card tokens in the system.
- The web server rules and content security policy as actually served.
- The client app beyond what the server enforces. Nothing in the client is trusted by
  the server.
- Dependencies beyond `npm audit`.

## Dependencies (`npm audit --omit=dev`, 18 November 2026)

- `api/`: no known vulnerabilities.
- `client/`: one high (`follow-redirects`, used by axios only outside the browser)
  fixed by updating the lock file. Two moderate remain, both in `react-router` 6 and
  fixed only in version 7, which is a breaking upgrade: an open redirect through a
  backslash in a link target, and a flaw in server-side rendering. The app builds no
  link or navigation from an address supplied by the visitor and does not render on
  the server, so neither is reachable today. **Upgrade to react-router 7 soon after
  launch** rather than relying on that staying true.
