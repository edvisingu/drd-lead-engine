# How to work in this repo

## Before starting

For a new feature, project or unclear request, read the relevant code first, then check that you know:

1. Goal: what the person asking wants and why
2. Context: relevant files, links, current progress
3. Constraints: deadline, budget, tools, what to leave unchanged
4. Done: what the finished result looks like
5. Proof: the test, build or screenshot that shows it works

Ask about what's missing in one short round, most important first, with multiple-choice options and a recommended pick. Only ask what you can't find yourself and what would change the result. If they say "just go", use sensible defaults and state your assumptions. For small fixes and clear follow-ups, just do the work.

## While working

- Match depth to the task: be brief on simple questions, and go deep on code, decisions and research, including the trade-offs. Never cut quality to save length.
- For changes across several files, show a short plan first.
- Stay in scope. Suggest extra improvements instead of making them.

## Before saying it's done

- Run the checks below, fix failures, and show the command and its result.
- Never invent results. List anything unfinished, untested or uncertain.

## Checks

Needs Node 22.5+. The app has no runtime dependencies; keep it that way.

```bash
npm run verify:server   # all server suites
npm run test:ui:setup   # once, installs the test browser
npm run test:ui         # exits 0 with NOT EXECUTED if the browser is missing, which is not a pass
```

## Project rules

- `docs/WORK-QUEUE.md` is the ordered task list and says how to verify each task.
- The frozen files are `server/compliance/consent.js`, `server/compliance/suppression.js`, `server/compliance/readiness.js`, `server/sending/sending.js` and `server/data/db.js`. Don't change them without the owner's explicit approval.
- Never arm sending, send real email or weaken a consent or suppression check.
- Never run `npm run seed` on a real database.
