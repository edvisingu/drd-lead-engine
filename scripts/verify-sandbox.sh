#!/usr/bin/env bash
# Run every suite in the sandbox and print one line per suite. The UI suite is
# run without DRD_ADMIN_PASSWORD until it is made hermetic (QA-1).
cd "$(dirname "$0")/.."
suites=(test stress e2e test:gmail test:runner test:replies test:sequences test:calendar test:unsub test:exposure test:assets test:transport)
fail=0
for s in "${suites[@]}"; do
  out=$(scripts/sandbox.sh npm run --silent "$s" 2>&1); rc=$?
  line=$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g' | grep -E "passed, [0-9]+ (failed|FAILED)|ALL [0-9]+ .*PASSED|[0-9]+ passed, [0-9]+ FAILED" | tail -1)
  printf '%-16s rc=%s  %s\n' "$s" "$rc" "${line:-<no summary line>}"; [ $rc -ne 0 ] && fail=1
done
out=$(scripts/sandbox.sh env DRD_ADMIN_PASSWORD= npm run --silent test:ui 2>&1); rc=$?
line=$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g' | grep -E "UI FLOW|SKIP|FAILED" | tail -1)
printf '%-16s rc=%s  %s\n' "test:ui" "$rc" "${line:-<no summary line>}"; [ $rc -ne 0 ] && fail=1
exit $fail
