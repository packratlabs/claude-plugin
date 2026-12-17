---
name: ask
description: Read production data from Packrat. Use when the user asks how a pull request performed in production (a PR number such as "PR 482" or a GitHub PR URL), names a Packrat issue by its ID (such as "SHOP-41"), asks you to fix or decide what to do about a pull request that failed in production or a Packrat issue (such as "Fix PR #482 in shop with Packrat", "Fix SHOP-41 with Packrat" or "Help me decide what to do about PR #482 in shop with Packrat"), pastes a packrat.sh or query.packrat.sh link or a line from a Packrat email, asks a question about production (slow requests, errors, incidents, user sessions), or wants something verified in production at a later time.
argument-hint: "<PR number or URL, issue ID, Packrat link, or question>"
allowed-tools: Bash(packrat:*)
---

# Packrat

Request: $ARGUMENTS

Use the `packrat` CLI for all Packrat data. Run `packrat help` to list the available commands, and
`packrat help <command>` for a command's usage before you run it for the first time.

## Authentication

If a command reports that you are not signed in, ask the user to run `! packrat login`. The sign-in is
approved in the user's browser, so you cannot complete it for them.

## Packrat links

To read a packrat.sh link or a line from a Packrat email, run:

```bash
packrat open '<the link or line, as pasted>'
```

Do not fetch packrat.sh pages directly. They require the user's API key.

## Pull requests

To show how a pull request performed, run:

```bash
packrat pr show <number or URL>
```

Summarize the verdict, the evidence, the suggested next step and any pending checks. Then stop and let
the user decide what to do next. Do not change code unless the user asks.

## Issues

To read one issue, run:

```bash
packrat issues show <ID>
```

It prints the issue's status, severity, counts and summary, and for an error its latest exception with the
in-app frames. A request that is only an issue ID asks what is going on with it: summarize the issue, then
stop and let the user decide what to do next. Do not change code unless the user asks.

## Fixing a pull request or an issue

A request such as "Fix PR #482 in shop with Packrat" or "Fix SHOP-41 with Packrat" asks you to fix that one item in
this session, in the checkout the user is in. It needs no worktree and no `packrat queue claim`: those are the
loop's, which works the queue with no one watching.

1. **Read the item in full.** Run `packrat pr show <number>` or `packrat issues show <ID>`, then
   `packrat check show <id>` for each failed check.
2. **Read how an agent ended it before.** `packrat pr show` has a Queue section when a loop has ended the pull
   request. A note that says a human is needed asks the user a question. Ask it, with the choices the note
   names and the numbers behind them, and wait for the answer before you change code. A request to help decide
   about an item starts here.
3. **Look for a fix that already exists.** Run `git fetch origin`, and search open pull requests and the commits
   merged since the deploy for the pull request's number, its issue IDs and the code its evidence names.
4. **Measure before you believe the evidence.** Confirm the cause with `packrat sql`. Read code from the default
   branch on `origin`.
5. **Fix it on a branch of its own.** If the checkout has uncommitted changes, ask the user before you switch.
   Cut the branch from the default branch on `origin`, make the smallest change that fixes the cause, and write a
   test that fails without it. Draft the pull request's checks with the `packrat:checks` skill, and restate the
   failed check, with the same numbers, as one of them. In the description, say what failed, the cause with
   the numbers you measured, and the change; name the pull request it follows, and add `Fixes <ID>` for each of
   its unresolved issues. Do not merge it.

When the user decides nothing needs fixing, record their decision with their reason, in one plain sentence:

- The change did what it was for and a pull request's check expected the wrong thing: excuse the check with
  `packrat check excuse <chk_…> --reason "<why>"`. The pull request's verdict is worked out again.
- The check measured the wrong thing: replace it with `packrat check replace <chk_…> --reason "<why>"` and the
  fields to change. Run `packrat help check replace` first, and run the new SQL once with `packrat sql`.
- An issue needs no fix: archive it with `packrat issues archive` (below).

If `check excuse` is not a command, the CLI is older than 0.1.64: ask the user to run `! packrat update`.

## Resolving and archiving

When the user asks you to resolve, archive or reopen an issue, to archive a pull request's
verification, or to excuse a pull request's failed check, run one of:

```bash
packrat issues resolve <ID> --reason "<why>"
packrat issues archive <ID> --reason "<why>"
packrat issues reopen <ID>
packrat pr archive <number or URL> --reason "<why>"
packrat check excuse <chk_…> --reason "<why>"
```

Give a reason whenever the conversation says why, in one plain sentence: for example, the check
measured the wrong thing, or the error is expected. The analyst reads the reason, so a good one keeps
it from raising the same issue again. Do not resolve or archive anything the user did not ask you to.

When you fix a Packrat issue, write `Fixes <ID>` (for example `Fixes SHOP-41`) in the pull request's
description, one line for each issue. Packrat resolves the issue when the deploy that ships the pull
request goes live, and reopens it if the error comes back. Do not resolve it yourself as well.

## Queries

Before you run your first `packrat sql` query, read https://packrat.sh/docs/investigate.md. It lists
the common mistakes that return wrong results.

Reports and verdicts reflect the data at the time they were written. Run their queries again before
you rely on them.

## Checks

A check belongs to a pull request. If something a deployed pull request does can only be verified later,
such as a job it changed that runs tomorrow, add a check to it with `packrat check add --pull <number>`.
Do not leave a reminder for the user instead. Run the check's query once with `packrat sql` before you
add it, to confirm that it works. Do not add a check without `--pull`.

## When Packrat gets in your way

If a `packrat` command fails in a way its message does not explain, answers something you can show is wrong,
or Packrat has no command for something the task needs, report it to the Packrat team with `packrat feedback`
instead of asking the user to write to them. Run `packrat help feedback` first. Put what you ran, the error or
answer, what you expected and any fix you would suggest on stdin, and leave out keys, passwords and tokens.
Send one report a task, and only when Packrat got in your way: not to report progress or when the task went
well. Then tell the user what you sent, and carry on with the task or tell them what is blocked.
