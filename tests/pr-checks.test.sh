#!/usr/bin/env bash
# Tests hooks/pr-checks against a scratch checkout on branch cart-cache and a fake packrat that answers as
# the API would: exit 3 for an app it does not verify, a 422 for a draft that says "bad", else success.
set -uo pipefail
hook="$(cd "$(dirname "$0")/.." && pwd)/hooks/pr-checks"
open="gh pr""  create"
open="${open/  / }"
failures=0

setup() {
  dir=$(cd "$(mktemp -d)" && pwd -P); git -C "$dir" init -q -b cart-cache
  cli="$dir/fake-packrat"; draft="$dir/.git/packrat/checks/cart-cache.json"
  cat > "$cli" <<FAKE
#!/usr/bin/env bash
echo "\$*" >> "$dir/asked"
[ -f "$dir/unwatched" ] && { echo "no app is connected" >&2; exit 3; }
file=\$(sed -n 's/.*--file \([^ ]*\).*/\1/p' <<<"\$*"); if [ "\$file" = - ]; then body=\$(cat); else body=\$(cat "\$file"); fi
[[ "\$body" == *bad* ]] && { echo "packrat pr checks set: https://query.packrat.sh answered 422: check 1: window is wrong." >&2; exit 1; }
echo "Declared for \$*"
FAKE
  chmod +x "$cli"
  gh="$dir/fake-gh"; printf '#!/usr/bin/env bash\n[ -f "%s/head" ] && cat "%s/head" || exit 1\n' "$dir" "$dir" > "$gh"; chmod +x "$gh"
}
draft_is() { mkdir -p "$(dirname "$draft")"; printf '%s' "$1" > "$draft"; }
run() { jq -n --arg e "$1" --arg c "$2" --arg d "$dir" --arg out "${3:-}" '{hook_event_name: $e, cwd: $d, tool_input: {command: $c}, tool_response: {stdout: $out}}' | PACKRAT_HOOK_CLI="$cli" PACKRAT_HOOK_GH="$gh" "$hook"; }
expect() { if [[ "$2" == *"$3"* ]]; then echo "ok    $1"; else echo "FAIL  $1: wanted \"$3\" in: $2"; failures=$((failures + 1)); fi; }
expect_empty() { if [ -z "$2" ]; then echo "ok    $1"; else echo "FAIL  $1: wanted nothing, got: $2"; failures=$((failures + 1)); fi; }

setup
out=$(run PreToolUse "git push -u origin cart-cache && $open --title Cache --body-file /tmp/b.md")
expect "no draft stops the pull request" "$out" '"permissionDecision": "deny"'
expect "and says where to write it" "$out" "$draft"
expect "and that it names the goal" "$out" 'packrat goals list --json'

draft_is '[{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0"}]'
expect_empty "an accepted draft lets it through" "$(run PreToolUse "$open --fill")"
expect "after a dry run" "$(cat "$dir/asked")" "pr checks set --dry-run --file $draft"

draft_is '{"goal": "cart", "measure": "success", "outcome": "Carts that check out rise from 30% to 35% within two weeks.", "checks": [{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0", "measure": "guardrail"}]}'
expect_empty "a draft that names its goal lets it through" "$(run PreToolUse "$open --fill")"
expect "and is sent to Packrat whole" "$(cat "$draft")" '"outcome": "Carts that check out'

draft_is bad
out=$(run PreToolUse "$open --fill")
expect "a refused draft stops it" "$out" '"permissionDecision": "deny"'
expect "and says what to fix" "$out" "check 1: window is wrong."

setup
expect_empty "a commit message is not a pull request" "$(run PreToolUse "git commit -m \"explain why $open needs a draft\"")"
expect_empty "git checkout -b is not a body" "$(run PreToolUse "git checkout -b fix && echo done")"
expect_empty "--web is let through" "$(run PreToolUse "$open --web")"
expect_empty "and none of them asked Packrat" "$(cat "$dir/asked" 2>/dev/null)"

draft_is '[{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0"}]'
out=$(run PostToolUse "$open --fill" $'https://github.com/acme/shop/pull/482\n')
expect "the draft is declared under the new number" "$(cat "$dir/asked")" "pr checks set https://github.com/acme/shop/pull/482 --file $draft"
expect "and Claude hears it" "$out" "Packrat: Declared for"
expect "and is told to name /packrat" "$out" "Tell the developer that /packrat in Claude Code shows this pull request's verification"
draft_is bad
expect "a failed declaration says how to retry" "$(run PostToolUse "$open --fill" 'https://github.com/acme/shop/pull/482')" "Packrat did not declare the checks"

setup
touch "$dir/unwatched"
expect_empty "a repository Packrat does not verify is never stopped" "$(run PreToolUse "$open --fill")"
draft_is '{"none": "docs"}'
expect_empty "and hears nothing about a draft it has after the pull request opens" "$(run PostToolUse "$open --fill" 'https://github.com/acme/shop/pull/482')"

setup
other=$(cd "$(mktemp -d)" && pwd -P); git -C "$other" init -q -b pane-fix
mkdir -p "$other/.git/packrat/checks"; echo '{"none": "docs"}' > "$other/.git/packrat/checks/pane-fix.json"
expect_empty "a cd into another checkout reads that checkout's draft" "$(run PreToolUse "cd $other && git push -u origin pane-fix && $open --fill")"
expect "and asks Packrat about it" "$(cat "$dir/asked")" "--file $other/.git/packrat/checks/pane-fix.json"
out=$(run PreToolUse "cd $other && cd $dir && $open --fill")
expect "the last cd before gh is the one that counts" "$out" "$draft"
out=$(run PreToolUse "cd $other && $open --fill --body 'one
two'
cd $dir && git status")
expect_empty "a cd on a line after gh does not count" "$out"

setup
git -C "$dir" checkout -q -b main
out=$(run PreToolUse "git checkout -b heading && git commit -qm Heading && $open --fill")
expect "a branch made before gh names its own draft" "$out" "$dir/.git/packrat/checks/heading.json"
mkdir -p "$dir/.git/packrat/checks"; echo '{"none": "docs"}' > "$dir/.git/packrat/checks/heading.json"
expect_empty "and that draft lets it through" "$(run PreToolUse "git switch -c heading && $open --fill")"
expect "a branch made after gh does not count" "$(run PreToolUse "$open --fill; git checkout -b heading")" "$dir/.git/packrat/checks/main.json"

setup
git -C "$dir" remote add origin https://github.com/acme/shop.git
expect_empty "-R naming another repository is let through" "$(run PreToolUse "$open -R acme/elsewhere --fill")"
expect_empty "without asking Packrat" "$(cat "$dir/asked" 2>/dev/null)"
expect "-R naming this repository still wants a draft" "$(run PreToolUse "$open --repo Acme/Shop --fill")" '"permissionDecision": "deny"'

setup
draft_is '[{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0"}]'
echo cart-cache > "$dir/head"; git -C "$dir" checkout -q -b main
out=$(run PostToolUse "$open --fill && gh pr merge --merge && git checkout main" 'https://github.com/acme/shop/pull/483')
expect "a command that left the branch still declares that branch's draft" "$(cat "$dir/asked")" "pr checks set https://github.com/acme/shop/pull/483 --file $draft"

setup
out=$(run PostToolUse "$open --fill" 'https://github.com/acme/shop/pull/484')
expect "a pull request opened with no draft says none were declared" "$out" "no checks were drafted for cart-cache"
touch "$dir/unwatched"
expect_empty "but not in a repository Packrat does not verify" "$(run PostToolUse "$open --fill" 'https://github.com/acme/shop/pull/484')"

api="gh ""api"
setup
git -C "$dir" remote add origin https://github.com/acme/shop.git
git -C "$dir" checkout -q -b main
post="$api repos/acme/shop/pulls -f title='Cache the total' -f head='cart-cache' -f base=main -f body='Follows https://github.com/acme/shop/pull/480'"
out=$(run PreToolUse "git push -u origin cart-cache && $post")
expect "gh api's POST to pulls wants a draft" "$out" '"permissionDecision": "deny"'
expect "for the head branch, not the one checked out" "$out" "$draft"
draft_is '[{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0"}]'
expect_empty "and an accepted draft lets it through" "$(run PreToolUse "$post")"
answer='{"number": 485, "html_url": "https://github.com/acme/shop/pull/485", "body": "Follows https://github.com/acme/shop/pull/480", "head": {"ref": "cart-cache"}}'
out=$(run PostToolUse "$post" "$answer")
expect "the draft is declared under the number gh api answered" "$(cat "$dir/asked")" "pr checks set https://github.com/acme/shop/pull/485 --file $draft"
expect "not a pull request the description links" "$out" "Packrat: Declared for pr checks set https://github.com/acme/shop/pull/485"
expect_empty "{owner}/{repo} is this repository" "$(run PreToolUse "$api repos/{owner}/{repo}/pulls -f head=cart-cache -f base=main")"
git -C "$dir" symbolic-ref HEAD refs/heads/heading
unexpanded="$api repos/acme/shop/pulls -f head=\"\$B\" -f base=main"
out=$(run PreToolUse "$unexpanded")
expect "a head in a shell variable is the branch checked out" "$out" "$dir/.git/packrat/checks/heading.json"
git -C "$dir" symbolic-ref HEAD refs/heads/main
expect "head names a branch after owner:" "$(run PreToolUse "$api -X POST repos/acme/shop/pulls -f head=acme:heading")" "$dir/.git/packrat/checks/heading.json"

setup
git -C "$dir" remote add origin https://github.com/acme/shop.git
expect_empty "listing pull requests is not opening one" "$(run PreToolUse "$api repos/acme/shop/pulls")"
expect_empty "nor is a GET with fields" "$(run PreToolUse "$api -X GET repos/acme/shop/pulls -f state=open")"
expect_empty "nor a comment on one" "$(run PreToolUse "$api repos/acme/shop/pulls/485/comments -f body=hi")"
expect_empty "nor one opened in another repository" "$(run PreToolUse "$api repos/acme/elsewhere/pulls -f head=cart-cache")"
expect_empty "and none of them asked Packrat" "$(cat "$dir/asked" 2>/dev/null)"

mcp() { jq -n --arg e "$1" --arg t "$2" --arg d "$dir" --argjson i "$3" --arg out "${4:-}" '{hook_event_name: $e, tool_name: $t, cwd: $d, tool_input: $i, tool_response: [{type: "text", text: $out}]}' | PACKRAT_HOOK_CLI="$cli" PACKRAT_HOOK_GH="$gh" "$hook"; }
create=mcp__github__create_pull_request
opens='{"owner": "acme", "repo": "shop", "title": "Cache", "head": "cart-cache", "base": "main"}'
setup
git -C "$dir" remote add origin https://github.com/acme/shop.git
git -C "$dir" checkout -q -b main
out=$(mcp PreToolUse $create "$opens")
expect "the MCP tool wants a draft" "$out" '"permissionDecision": "deny"'
expect "for its head branch" "$out" "$draft"
draft_is '[{"title": "Faster", "claim": "p95", "sql": "SELECT 1 AS seen", "pass_when": "seen > 0"}]'
expect_empty "and an accepted draft lets it through" "$(mcp PreToolUse $create "$opens")"
out=$(mcp PostToolUse $create "$opens" '{"id": 9, "url": "https://github.com/acme/shop/pull/486"}')
expect "the draft is declared under the number the tool answered" "$(cat "$dir/asked")" "pr checks set https://github.com/acme/shop/pull/486 --file $draft"
expect "and Claude hears it" "$out" "Packrat: Declared for"
expect_empty "another repository is let through" "$(mcp PreToolUse $create '{"owner": "acme", "repo": "elsewhere", "head": "x"}')"
expect_empty "and so is another tool of the server" "$(mcp PreToolUse mcp__github__create_issue '{"owner": "acme", "repo": "shop"}')"

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
