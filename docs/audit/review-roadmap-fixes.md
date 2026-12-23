# Review: `sleepytoken/roadmap-fixes` (`1ff4475..7b057fd`)

Reviewed 2026-12-23 by an outside reviewer who assumed every commit was wrong
until a check showed otherwise. The questions I worked through are in
`GRILL.md` (Q12 to Q25).

## Summary

| Commit | Subject | Verdict |
|---|---|---|
| `a980daf` | Seed refuses to wipe a database that holds real data (roadmap 22) | **Merge with fix** `3b3fee0` |
| `630882c` | Research and email generation work on imported companies (roadmap 6) | Merge |
| `1515a62` | Draft and Paused campaigns defer their steps (roadmap 2) | Merge. **Sending changes**, see below |
| `daa4af2` | ensurePolling revives a DONE reply-poll job (roadmap 21) | Merge |
| `2dc4981` | Overlapping runs in one process no longer raise a false alert (roadmap 18) | Merge. **Sending changes**, see below |
| `1bced81` | CSRF compares Host and Origin through the URL parser (roadmap 19) | Merge |
| `779fb7a` | `npm run restore` | **Merge with fix** `5465fe9` |
| `dd2c6f8` | QA-3, test only | Merge |
| `9aaf56d` | Research names only what it read; openers never cite a signal (roadmap 7) | Merge |
| `e49ef65` | Personal pages screen shows a draft's research notes (roadmap 12) | **Merge with fix** `e517c8c` |
| `9fa13ab` | Docs use main | Merge |
| `6d55dc7` | QA-4, test only | Merge |
| `05147b8` | QA-6; the invalid_grant reconnect hint | Merge |
| `7b057fd` | QA-13, test only | Merge |

**Recommendation:** merge the branch with the three fix commits on top. None
of the 14 commits makes sending easier, apart from the two intended changes
described under "Sending direction". The frozen files are unchanged
(`git diff 1ff4475..HEAD` on the four files is empty).

## Method

- **Revert check (D3).** For each commit that changed source, I checked out
  that commit in a scratch worktree. Then I put the parent's version of its
  source files back, kept the commit's own tests, and ran those test files.
  A new check that still passes on the old source does not test the fix. The
  script is `tmp/review-2026-12-23/revcheck.sh`, and its logs sit beside it.
  The Google and Anthropic env vars were blanked for those runs.
- **Test-only commits (D4)** were judged by reading them, plus the mutation
  evidence earlier runs recorded. QA-3 can't be mutated without editing frozen
  `readiness.js`, so it was judged by reading only.
- **Findings (D6).** A finding counts only if a test reproduces it on HEAD
  first. Each finding below has a test that failed on `7b057fd` and passes
  with its fix.

## Revert-check results

Each commit's suites, as pass / fail, with its source files and then without them:

| Commit | Suites | With fix | Old source | Checks that fail without the fix |
|---|---|---|---|---|
| `a980daf` | suppression | 37 / 0 | 33 / 4 | refuses a real DB, list untouched, refuses after a real contact, nothing wiped |
| `630882c` | api | 186 / 0 | 172 / 14 | research, email, lookalikes and detail return 500 for both imported shapes |
| `1515a62` | sequences | 107 / 0 | 101 / 6 | deferred not dropped, job re-queued, one job per hour, sends after resume |
| `daa4af2` | replies | 115 / 0 | 111 / 4 | a DONE poll is re-queued and recurs; a queued poll without a repeat recurs |
| `2dc4981` | transport | 85 / 0 | 82 / 3 | loser sees in_flight, no critical alert, no stale exit_reason |
| `1bced81` | exposure | 94 / 0 | 92 / 2 | Host case, default port on one side |
| `779fb7a` | ops | 26 / 0 | 14 / crash | `backup.restore` doesn't exist on the old source, so the suite exits 1 at the first restore check |
| `9aaf56d` | api | 199 / 0 | 188 / 11 | sources, recommendation, opener, subject, strength (imported, demo, browser) |
| `e49ef65` | assets | 56 / 0 | 54 / 2 | the listed draft carries notes, and they match POST's |
| `05147b8` | transport | 115 / 0 | 114 / 1 | invalid_grant keeps its reason and hint |

Every source commit has at least one check that fails without its fix. The
checks that pass on the old source are guards: things that were already
true, like "a hand-written draft has no notes" or "Host with userinfo never
matches". I counted that as fine.

## Per commit

### `a980daf` Seed refuses to wipe a real database. **Merge with fix**

The commit's refusal and single transaction work as claimed (4 of its checks
fail on the old `seed.js`).

**Finding (reproduced, fixed):** the demo test looks at orgs, companies,
contacts and consents, but never at suppressions. A demo DB where an outside
address had been suppressed still counted as demo, and re-seeding wiped that
unsubscribe. That's the table this commit exists to protect.

**Fix:** every suppression must be one the seed itself creates: a demo
contact's address, or the demo competitor domain. Test:
`suppression.test.js` §5, "seed refuses a demo database holding a suppression
it did not create" (failed on HEAD, now passes).

### `630882c` Imported companies. **Merge**

`hydrateCompany` now forces the list fields to be arrays, and the engine copy
drops missing fields. This lets you draft for real imported companies, which
used to return a 500. Every send still goes through `sending.send`'s gate.

### `1515a62` Draft and Paused campaigns defer steps. **Merge**

The logic is correct. A deferred step re-enters `runStep` and goes through
every check and the gate again. The idempotency key per hour bucket stops two
runs in the same hour from queuing twice (pinned by a test).

**Not fixed, owner should know:** every hour, each paused lead leaves one DONE
job row behind, and nothing prunes `jobs`. The campaign check runs before the
lead check, so leads that have already exited keep deferring too. This isn't
a safety problem. Fixing it means a runner "reschedule" result or a prune
job. Both are runner changes, so they're left out (D12).

### `daa4af2` Reply polling revived. **Merge**

A DONE poll is re-queued with a repeat, and RUNNING rows are left alone.
Polling reads opt-outs, so this makes sending *harder*.

### `2dc4981` Overlapping runs. **Merge**

Nothing is awaited between the `prior` query and `inFlight.add`, so in one
process an overlapping run sees either the key or nothing. A crash or a
second process still goes to NeedsReview.

**Observation (not a defect):** if `sending.send` never settled, the key would
stay in the set, and every later run in that process would return
`in_flight` with no alert. The Gmail transport has a request deadline (pinned
by transport.test.js, "recorded FAILED with a deadline error"), so a real send
settles. QA-5 now pins both sides: after a restart the step goes to a person,
and within the same process it stays `in_flight`.

### `1bced81` CSRF Host/Origin. **Merge**

The only new matches are case differences and a spelled-out default port. A
Host header with userinfo, a path, a backslash or whitespace never matches,
and `Origin: null` still gets a 403. A browser attacker controls neither
header.

### `779fb7a` `npm run restore`. **Merge with fix**

The file handling is careful. It verifies the backup, refuses to restore a
file over itself or while the `-wal` is non-empty, copies to a temp file and
checks it, takes a safety snapshot, renames, then verifies again.

**Findings (all reproduced on HEAD, fixed in one commit):**

- **(a) Arming came back.** An armed backup was restored armed (invariant 3).
- **(b) Later unsubscribes were lost.** Suppressions and consent revocations
  recorded after the backup disappeared (CASL s.11(3)).
- **(c) Any SQLite file was accepted.** A file without the app's tables
  restored `ok: true` and replaced the live DB, so the next boot would start
  with an empty suppression list.

**Fix:** before the rename, the copy is disarmed (a `disarm` audit row by
`restore` for each org). Suppressions and revocations are carried forward
from the safety snapshot. SENT/DRAFTED sends that aren't in the backup are
listed under `sendsNotInBackup`. A file without the core tables is refused
with `not_a_drd_database`, even with `--force`. DEPLOY.md describes all of
this.

**Trade-off:** restoring to undo a mistaken mass-suppression now brings the
suppressions back, and they have to be removed by hand.

Test: `ops.test.js`, "A restored database is safe to start" (9 checks failed
on HEAD). I also ran the DEPLOY drill by hand on `tmp/restore-drill/`.

**Minor, not fixed:** two restores within the same second fail with
`safety_snapshot_failed` (the snapshot name has one-second resolution). It
fails safe.

### `dd2c6f8` QA-3 (test only). **Merge**

The test starts from a fixture where every check passes, breaks exactly one
check, and asserts that the refusal names only that key. Judged by reading
only, because a mutation test would mean editing frozen `readiness.js`.

### `9aaf56d` Research provenance, no signal in openers. **Merge**

Generated copy is now more cautious. Sources name what was actually used.
The Claude prompt in `server/intel/ai.js` still asks for a trigger. That was
carried over from the earlier run and is dead without the SDK. NOTES only.

### `e49ef65` Reviewer notes on the Personal pages list. **Merge with fix**

The notes are escaped, appear on drafts only, and never reach the public
page.

**Finding (reproduced, fixed):** `POST /v1/assets` with a headline and brief
supplied stores the client's `research_id` unchecked. The list then showed
that report's notes, so a reviewer could see another company's research as
if it were this prospect's.

**Fix:** a report is attached only when its `company_id` is the asset
contact's company. Test: `assets.test.js`, "a draft pointing at another
company's research lists without those notes" (failed on HEAD).

Companies and research reports have no `org_id`, so research is a shared
catalogue. That's a design question for the owner, not something this branch
changed.

### `9fa13ab` Docs. **Merge**

Docs only.

### `6d55dc7` QA-4 (test only). **Merge**

The previous run shifted each of 5 limits through a wrapper around the
exported `LIMITS`, and each shift was caught. Reading the section agrees.

### `05147b8` QA-6 and the invalid_grant hint. **Merge**

With Google's real reply shape, the old message was the description alone, so
the hint never matched. Only the error text changes, and the tests pin "no
retry". Its 1 hint check fails on the old `gmail.js`.

### `7b057fd` QA-13 (test only). **Merge**

The previous run made `live()` ignore expiry, and 4 checks failed.

## Sending direction

- **`1515a62`:** resuming a paused campaign now sends its deferred steps
  within an hour. Before, those leads were silently stranded. This is what
  roadmap item 2 asked for, and every send still needs consent and arming,
  and still goes through the gate and the caps. If you'd rather keep a paused
  lead paused, revert this commit.
- **`2dc4981`:** a lead hit by an overlapping run in the same process carries
  on instead of being stopped at NeedsReview. That stop was a false positive.
  The winning run decides the outcome, and blocks the lead itself if its send
  fails.

## Left for the owner (D12)

- Paused-campaign job growth (above).
- Restoring while the server is running: the old inode keeps taking writes
  after the rename. The only guard is the non-empty `-wal` refusal. A lock
  file would be a new mechanism.
- The trigger request in the `ai.js` prompt.
- Two restores in one second (above).
