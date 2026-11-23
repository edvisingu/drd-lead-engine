#!/usr/bin/env bash
# Run a command with a scrubbed environment: only PATH, HOME, NODE_PATH and the
# dummy values in .env.test. Refuses to run if any real-looking credential
# variable would survive. Usage: scripts/sandbox.sh npm run verify
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tmp
# .env.test is gitignored; a fresh clone starts from the committed dummy example.
[ -f .env.test ] || cp .env.test.example .env.test
vars=()
while IFS= read -r line; do
  [[ -z "$line" || "$line" == \#* ]] && continue
  vars+=("$line")
done < .env.test
for v in "${vars[@]}"; do
  case "${v%%=*}" in
    GOOGLE_*|GMAIL_*|ANTHROPIC_*|OPENAI_*|SMTP_*|*_REFRESH*)
      echo "sandbox: refusing, .env.test sets ${v%%=*}" >&2; exit 2;;
  esac
done
exec env -i PATH="$PATH" HOME="$HOME" NODE_PATH="${NODE_PATH:-}" "${vars[@]}" "$@"
