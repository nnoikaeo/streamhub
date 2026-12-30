# Containment After an Emergency Rules Deploy

`npm run rules:containment` weighs, offline, what **one** deploy of the emergency rules `ER-2` means for containment. Rules do not cover the server API, which uses the Admin SDK. So the deploy contains an incident only if the API was closed, or shown to be safe, before it and after it.

It answers two questions and keeps them apart:

| Field | Question | Decided by |
|---|---|---|
| `deployment` | Did `ER-2` become active through the approved run? | [`rules:evidence`](rules-evidence.md), run unchanged inside this command |
| `containment` | What does that mean with the API as it was? | This command |

It never deploys, moves traffic, calls an API or reads a credential.

> **Status: development only.** It has seen synthetic papers only. Filling them in during a real incident has not been rehearsed, and the limit of `rules:evidence` that the CLI log format is unproven applies here too.

## Usage

```bash
npm run rules:containment -- \
  --approval-sha256 <SHA-256> --approvals-sha256 <SHA-256> \
  --targets <FILE> --approval <FILE> --approvals <FILE> --record <FILE> \
  --rules-approval <FILE> --rules-record <FILE> --transcript <FILE>
```

Run it in a clean checkout of the approved commit. The two hashes come from the owner's own note, not from whoever hands over the files. The files stay outside the repository; links, files over 64 KiB (the log: 8 MiB) and one file given twice are refused. It refuses to run in CI.

| Exit | `containment` | Meaning |
|---|---|---|
| 10 | `full-candidate` | Everything needed for full containment is there and agrees. **The owner decides** |
| 13 | `partial` | The rules are in place; the API is not shown to be closed or safe. `reason` says why |
| 12 | `not-shown` | Stop. `problem` has the code. `deployment` can still be `verified` |
| 2 | | The arguments |

There is no exit code 0. A partial result never becomes a full one in the same round, and no result is an approval of anything: `approval.scope` is what the owner allowed, `containment` is what came of it.

## The papers

Strict JSON with `schema: 3`. Every field is required, unknown ones are refused, times are UTC. The exact forms are in [inputs.ts](../../scripts/rulesContainment/inputs.ts).

| Paper | Written by | Holds |
|---|---|---|
| Targets | Owner, before any evidence | Project, environment, region, service; the approved `serving` revision and the `closing` one, or `null` |
| Approval | Owner | One rules deploy, `full` or `partial`; run, attempt, step and path; the accounts that must stay off; hashes of the targets and of the rules approval |
| Approvals | Owner | Every approval to move the API traffic in this round: which way, to which revision, until when |
| Record | Operator | Events, readings, checks and the approvals that were used |

`--rules-approval`, `--rules-record` and `--transcript` are the three files of `rules:evidence`.

An operation and its approval have to match: `deploy ER-2` needs `rules:ER-2:full`, `deploy ER-2 only` needs `rules:ER-2:partial`. `close-started` needs `traffic:closing`, `reopen-started` needs `traffic:serving` with `acknowledgesOpen`. A use in the ledger starts with `rules:`, `traffic:`, `account:` or `other:`.

## What counts

- **Closed**: the closing revision has all the traffic, and both Hosting and the direct address answer `503 SERVER_CLOSED` while `/api/livez` answers 200. See [release-candidates.md](release-candidates.md).
- **Safe**: the approved serving revision has all the traffic, a `controls` check of that very revision passed in this round, and every held account was read as `disabled`.
- **Proof is a reading.** An event such as `close-proven` names the reading that shows it. A command that succeeded proves nothing.
- **Order decides.** A loss (`evidence-lost`, `found-unsafe`), a closing and a reopening end all earlier evidence. A later good reading does not undo a loss: closing with an approval of its own and reading it again does. Two events at the same time are refused.
- **An account has its own clock.** A reading collects what was read of the accounts earlier, so the time of the reading does not say which came first. What counts is `held[].readAt`. An account that was off and then on is a stop when the API is opened again (`ACCOUNT_REOPENED`), also when it was turned off once more. An account time after its reading is a stop (`ACCOUNT_TIMES_INVALID`). The same account read both off and on at one moment has no order, and that is a stop of its own (`ACCOUNT_ORDER_AMBIGUOUS`).
- **After a loss** the API has to be closed when a closing revision is ready. When none is, or closing failed, the round stays partial.
- **Every check that did not pass counts**, also when no reading points at it. Each one that hits what is relied on needs a loss event of its own that names it.
- **A reading that says otherwise** and has no event to explain it is a stop.
- **An approval is used once**, was issued before the operation, and is listed by both the owner and the operator. One for another incident, round, step, path or revision does not fit.
- **Opening the API** from the start of the deploy on is always a stop, with or without an approval.
- **Age is shown, not judged.** `ages` has the seconds; no limit has been decided.

## What it cannot show

| `limits` | Meaning |
|---|---|
| `FILES_NOT_SIGNED` | Whoever writes every file and knows the owner's note can make them agree |
| `LEDGER_IS_TYPED`, `READINGS_ARE_TYPED` | The operator typed them in. Nothing here has looked at a server |
| `OTHER_WAYS_IN_NOT_ASSESSED` | Sessions, tokens, open pages, and reports or sheets that anyone with the link can open |
| `NO_AGE_LIMIT` | See above |
| `OWNER_DECIDES`, `RESULT_IS_NOT_AN_APPROVAL` | No result ends an incident or allows a next step |

`notWeighed` lists checks of the kind `other` that did not pass. They say nothing about the API, but somebody should read them.

## Tests

[rulesContainment.test.ts](../../tests/scripts/rulesContainment.test.ts) has whole rounds and the command, and [rulesContainmentConditions.test.ts](../../tests/scripts/rulesContainmentConditions.test.ts) every condition by itself: whoever changes one adds the case that notices it. Both build every paper from [one fixture](../../tests/scripts/fixtures/rulesContainment.ts). All ids, times and revisions in it are made up.
