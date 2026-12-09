# Tester guide

How to try every feature of the DRD Lead Engine safely, and what you should see.
Every expected result below was checked against a running app on 24 November 2026 (commit `41b67a1`).
A shareable version with pass/fail checkboxes is linked from the session handoff.

## Safety rules (read first)

- Use the demo database only. Never import real people: use made-up addresses ending in .example.
- Never set GOOGLE_*, GMAIL_* or ANTHROPIC_API_KEY when testing. Without them the app cannot reach Gmail, Calendar or an AI provider.
- Nothing in this guide can send email. Every demo contact is blocked from sending by design, and sending stays switched off.
- Don't deploy anything, and don't test against a server someone else runs.

## Set up

1. Install Node 22.5 or newer from nodejs.org, then check it

   ```bash
   node -v
   ```

2. Get the code

   ```bash
   git clone --branch student-build/phase1-safe-parallel https://github.com/edvisingu/drd-lead-engine.git
   cd drd-lead-engine
   ```

3. Start the demo. The first run builds a sample database (268 companies, 696 contacts, 5 campaigns), then prints the address and a password

   ```bash
   npm run demo
   ```

4. Open http://localhost:8787 and sign in with the password it printed. The same command works on Windows, macOS and Linux.
5. Start over with clean sample data at any time

   ```bash
   npm run demo -- --fresh
   ```

6. Terminal tests: replace pick-a-test-password with the password npm run demo printed. The curl commands are for macOS/Linux; on Windows run them in Git Bash or WSL. Every npm command works in any Windows terminal.
7. Test the branch named above, not main. main is the original import and is missing every fix since; its counts (135 checks in npm test, 537 in total) show you are on the wrong branch.

When you report a problem, give the test ID, what you did, what you expected, what you saw, and a screenshot if it's on screen.

## Sign-in and sessions

### T01 · Sign-in is required

*Where:* Browser

**Do**

1. Open http://localhost:8787.
2. Enter a wrong password.
3. Enter the right password.

**You should see**

- A sign-in screen appears before anything else.
- Wrong password: “That password is not right.”
- Right password: the app opens on Overview.

### T02 · Password guessing is locked out

*Where:* Browser (private window)

**Do**

1. In a private window, enter a wrong password 11 times.
2. Then enter the correct password.

**You should see**

- Attempts 1–10 say “That password is not right.”
- From attempt 11 the message changes to “Sign-in failed. Try again.”
- The correct password is also refused for 15 minutes, for every browser on this computer. Stop the demo (Ctrl+C) and run npm run demo again to clear it.

> The lockout message is generic. The server says “Too many failed sign-in attempts”, but the screen doesn't show that. Report it if you think it should.

### T03 · Logging out ends that session on the server

*Where:* Terminal

**Do**

1. Sign in twice to get two sessions (A and B), log out with A, then try both:

```bash
curl -s -c a.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{"password":"pick-a-test-password"}' http://localhost:8787/v1/auth/login
curl -s -c b.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{"password":"pick-a-test-password"}' http://localhost:8787/v1/auth/login
curl -s -b a.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{}' http://localhost:8787/v1/auth/logout
curl -s -o /dev/null -w 'A %{http_code}\n' -b a.txt http://localhost:8787/v1/campaigns
curl -s -o /dev/null -w 'B %{http_code}\n' -b b.txt http://localhost:8787/v1/campaigns
```

**You should see**

- A prints 401: the logged-out session no longer works, even with the old cookie.
- B prints 200: other sessions stay signed in.

> Known gap: the app has no sign-out button yet, so logout can only be tested this way.

## The app is honest about what is real

### T04 · Sample data is labelled

*Where:* Browser

**Do**

1. Look at the status pill at the top and the banner on Overview.

**You should see**

- The pill reads “Live (partly sample)”, never just “Live”.
- A “PARTLY SAMPLE” banner lists which screens are live (Go live, Campaigns and their leads, Inbox replies, Job queue, Personal pages, suppressions) and which show generated sample data (Companies, People, …).

### T05 · Actions that only happen in the browser say so

*Where:* Browser

**Do**

1. Go to Campaigns and create a new campaign.
2. Or on AI Agent, approve or reject an ICP.

**You should see**

- The message ends “… in this browser only. Not saved to the server (this screen is a demo).”

### T06 · Go live shows what blocks sending

*Where:* Browser

**Do**

1. Open Go live.
2. Try to arm sending.

**You should see**

- On a fresh demo database there are 7 blocking checks: sample data present, 0 real contacts, no sender identity, no active mailbox, no public unsubscribe URL, email authentication (DNS), no legal/CPA clearance recorded.
- Arming is refused with a message, and the app stays disarmed.

## Importing contacts (consent is required)

### T07 · A valid row is accepted

*Where:* Browser

**Do**

1. Open Data & Compliance.
2. Click “Get template”. The template loads into the import box.
3. Import it as it is.

**You should see**

- 1 row accepted, 0 rejected.
- The result states that email verification was skipped.
- Go live: the “real contacts” check now passes. Mailbox and clearance still fail.

### T08 · Bad rows are rejected with line numbers and reasons

*Where:* Browser

**Do**

1. Keep the template's header line, and add a row whose email is “not-an-email”.
2. Add another row with an email but the six consent columns left empty.
3. Import.

**You should see**

- Both rows rejected, each listed with its line number.
- “not-an-email” → invalid email syntax.
- The row without consent is rejected.

> Known quirk: the row with no consent is rejected as “unparseable consent date”, because the date is checked first. It is still refused.

### T09 · Missing columns are explained

*Where:* Browser

**Do**

1. Import a CSV with only an email and name column.

**You should see**

- The error names the missing columns and explains why consent provenance is required up front.

## Suppression list (do-not-contact)

### T10 · Addresses are cleaned up when added

*Where:* Browser

**Do**

1. In Data & Compliance, add each of these as a suppression:
2. “  Mixed.Case@Example.COM ” (with the spaces)
3. “Jane Doe <JANE@club.example>”
4. “@spamdomain.example”

**You should see**

- Stored as mixed.case@example.com (Person)
- Stored as jane@club.example (Person)
- Stored as spamdomain.example (Domain: blocks the whole domain)

### T11 · Manual entries can be removed, recipients' opt-outs cannot

*Where:* Browser

**Do**

1. Click Remove on one of the entries you added.
2. Click Remove on kevin.roberts@summitworks.com (reason “Unsubscribe request”).

**You should see**

- Your manual entry is removed.
- The opt-out is refused: it came from the recipient and can't be removed here.

### T12 · Exports can't carry spreadsheet formulas

*Where:* Browser + spreadsheet app

**Do**

1. Add a suppression (any made-up address) and type “=1+1” as its reason.
2. Click “Export list” and open the file in Excel or Sheets.

**You should see**

- The cell shows the text '=1+1, not 2. Any value starting with = + - or @ is prefixed with an apostrophe.

## The sending flow (simulated, nothing leaves your computer)

### T13 · A full campaign, start to finish

*Where:* Terminal

**Do**

1. In a second terminal (the demo can keep running), run:

```bash
npm run simulate
```

**You should see**

- Gate refuses everything while sending is disarmed.
- Enrolment: 5 enrolled; Morgan (no consent record) and the demo contact refused.
- Step 1: 5 drafts. A repeat attempt for Sam is refused (already_sent) and no second draft is made.
- Jane's “Can we book a call” reply → Meeting Request, hot.
- Riley's “Please remove my address” → opt-out detected, suppressed.
- Alex's out-of-office → not a reply; Alex stays in the sequence.
- Casey's one-click unsubscribe → suppressed.
- Step 2 at 72 h: only Sam and Alex get a follow-up.
- Campaign numbers: delivered 0, drafted 7, failed 0.

### T14 · A real unsubscribe link works

*Where:* Browser

**Do**

1. Stop the demo, then start the app on the simulation's database (path printed at the end of T13):
2. Copy the unsubscribe URL from the printed draft, and replace https://leads.example.invalid with http://localhost:8787.
3. Open it and click “Unsubscribe me”.
4. Sign in, open Data & Compliance and try to Remove that address.

```bash
DRD_DB_PATH=tmp/simulation-XXXX.db DRD_ADMIN_PASSWORD=pick-a-test-password npm start
```

**You should see**

- A confirm page asks you to confirm removal from every list, across all brands.
- After clicking: “You have been unsubscribed”.
- The address appears in suppressions, and Remove is refused.

### T15 · A fake unsubscribe link is rejected

*Where:* Browser

**Do**

1. Open http://localhost:8787/u/not-a-real-token

**You should see**

- Not found. Nothing changes.

### T16 · The old “send campaign” shortcut is gone

*Where:* Terminal (signed in, cookie from T03)

```bash
curl -s -b b.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{}' http://localhost:8787/v1/campaigns/cmp_1/send
```

**You should see**

- “legacy_send_removed”: the route refuses and points to enrolment. It used to report fake sends.

## Security basics

### T17 · Private files are not served

*Where:* Browser

**Do**

1. Open http://localhost:8787/server/drd.db
2. Open http://localhost:8787/%2e%2e/etc/passwd

**You should see**

- Both are “not found”.

### T18 · Other websites can't act with your session

*Where:* Terminal

```bash
curl -s -b b.txt -H 'content-type: application/json' -H 'origin: https://evil.example' -d '{"value":"x@y.example"}' http://localhost:8787/v1/suppressions
curl -s -b b.txt -H 'content-type: text/plain' -H 'origin: http://localhost:8787' -d '{"value":"x@y.example"}' http://localhost:8787/v1/suppressions
```

**You should see**

- First: “cross_site_request”: refused.
- Second: “json_required”: refused.

### T19 · Bad settings are refused

*Where:* Terminal

```bash
curl -s -b b.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{"address":"o@drd.example","provider":"gmail-draft","daily_cap":"abc"}' http://localhost:8787/v1/mailboxes
curl -s -b b.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{"address":"o@drd.example","provider":"gmail-draft","daily_cap":20,"credential_env":"PATH"}' http://localhost:8787/v1/mailboxes
curl -s -b b.txt -H 'content-type: application/json' -H 'origin: http://localhost:8787' -d '{"kind":"sequence.step","payload":{}}' http://localhost:8787/v1/jobs
```

**You should see**

- “invalid_daily_cap”: must be a whole number from 1 to 2000.
- “invalid_credential_env”: only Gmail refresh-token names are allowed.
- “internal_kind”: sends can only be scheduled by the system.

### T20 · Every page has a content security policy

*Where:* Browser DevTools

**Do**

1. Open DevTools → Network, reload, select the first request and look at its response headers.

**You should see**

- A content-security-policy header is present, starting “default-src 'self'”.

## Automated checks

### T21 · The full automated suite passes

*Where:* Terminal

**Do**

1. Stop the demo first (Ctrl+C).

```bash
npm run verify
```

**You should see**

- 14 suites, 943 checks, 0 failed.
- The browser suite needs a one-time setup: npm run test:ui:setup. Without it the suite prints NOT EXECUTED instead of its 28 checks. That isn't a failure, but say so in your report.

## Known issues (don't file these again)

| ID | Issue | Detail |
|---|---|---|
| KI-1 | Personal pages crash for imported contacts | Creating a personal page for any imported contact returns a server error (500). The research step assumes a company sub-industry that imported companies don't have. Backlog item AI-3. Don't file it again. |
| KI-2 | No sign-out button | Logout works on the server (T03) but the app has no button for it. |
| KI-3 | Demo campaigns can't enrol anyone | The sample campaigns' email steps have no subject or body, so enrolment is refused (invalid_sequence). Use npm run simulate (T13) for the sending flow. |
| KI-4 | Import reason wording | A row with no consent at all is reported as “unparseable consent date” (T08). |

## Not testable by hand yet

Resolving alerts and resuming stopped leads have no data to act on in the demo database. The automated UI suite covers both (npm run test:ui).
