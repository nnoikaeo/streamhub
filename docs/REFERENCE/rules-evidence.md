# Evidence of a Firestore Rules Deploy

`npm run rules:evidence` checks, offline, what is known about **one** Firestore rules deploy that somebody already made by hand. It answers three questions that `rules:verify` cannot: did *this run* activate the release that is live, was it an approved run, and is anything missing.

It never deploys, retries, calls an API or reads a credential.

> **Status: development only.** The form of the Firebase CLI log was taken from the source of firebase-tools 15.39.0 and from its logger, not from a real deploy. It is not proven that the CLI's log shows the release's `updateTime`. Using this for a real release needs a recorded deploy to a non-production project first.

## Usage

```bash
npm run rules:evidence -- --approval <FILE> --record <FILE> --transcript <FILE>
```

Run it in a clean checkout of the approved commit. The three files stay **outside** the repository. The log can hold an e-mail address, a token and the rules text, so it must not go into git, a CI artifact, an issue or a pull request. The command refuses files inside the repository and refuses to run in CI.

| Exit | Decision | Meaning |
|---|---|---|
| 10 | `owner-decision` | The evidence is complete and agrees. The owner decides, also when the classifier says `PASS` |
| 11 | `complete-checks` | Good so far; the reading after propagation or the functional check is open |
| 12 | `stop` | Something is missing, contradicts, or is not approved. `problem` has the code |
| 2 | | The arguments |

There is no exit code 0, so `&&` never goes on to a next step.

## What a good result means

Exit 10 means **the deployment is verified**: one approved run activated the approved rules, or found them already active (`classifier.reason` is `ALREADY_ACTIVE`), the readings before, after and after propagation agree, and the functional check passed. If the CLI itself failed after the activation, `classifier.chk05` says `PASS_WITH_INCIDENT`. Nothing goes on by itself: every exit 10 waits for the owner, and so does what follows an exit 11 or 12.

`limits` lists what the result does not say.

| Code | When | Meaning |
|---|---|---|
| `LOG_FORMAT_UNPROVEN` | Always | The form of the CLI log is not proven against a real deploy |
| `FILES_NOT_SIGNED` | Always | Whoever writes all three files can make them agree |
| `CONTAINMENT_NOT_ASSESSED` | `purpose: emergency`, so `ER-1` and `ER-2` | **The deployment was checked; whether the incident is contained was not** |

For an emergency this command has not looked at:

- the server API. It uses the Admin SDK, which no rules file covers, so **ER-2 does not close it**. Whether it is closed, or open and safe, is a separate check;
- sessions, tokens and accounts;
- pages that are already open, and reports that are shared by link.

Full and partial containment both need more evidence than these three files hold. This command cannot tell them apart and never says that either was reached. That decision is the owner's, with that other evidence. For ER-2, [`rules:containment`](rules-containment.md) weighs that evidence as a separate answer.

A stop before classification prints `decision` and `problem` only. Once the approval has been accepted as an emergency one, it also prints `limits`. If the approval was refused or not read yet, the purpose is unknown and is not guessed.

## The three files

**Approval**, written by the owner. Strict JSON; every field is required and unknown ones are refused.

| Field | Value |
|---|---|
| `id` | `A–Z`, `0–9` and `-`, 3 to 40 characters |
| `purpose` | `normal` for `R-new`, `emergency` for `ER-1` and `ER-2` |
| `project`, `database`, `variant`, `commit`, `tree`, `blob` | As for `rules:verify`; `database` is `(default)` |
| `run`, `attempt` | The one run and attempt that is approved |
| `validFrom`, `validUntil` | UTC. The whole run has to be inside |
| `emergency` | SHA-256 of rules that must not remain active; `[]` when there are none |

**Record**, written by the operator. Same rules. `null` means "nobody knows", never "none".

| Field | Value |
|---|---|
| `approvalId`, `run`, `attempt` | The same as in the approval |
| `startedAt`, `endedAt`, `exitCode` | The CLI process as observed; the last two may be `null` |
| `clockSynchronized` | `true` when the clock was checked for this run |
| `freeze` | `startedAt` (not after the first reading), `confirmedAt` (not before the last check), `otherChanges` (0) |
| `credential` | `setting`: `GOOGLE_APPLICATION_CREDENTIALS`, `settingsPresent`: 1, `project`. Never the credential |
| `before`, `after`, `settled` | A reading, or `null`: `releaseName`, `rulesetId`, `updateTime`, `contentSha256`, `readAt` |
| `functional` | `result`: `passed`, `failed` or `not-run`; `checkedAt` |

There is no field for who activated the release. That is worked out from the log.

**Transcript**, the `firebase-debug.log` of this one run, with this command and nothing more:

```text
firebase deploy --only firestore:rules --project <PROJECT> --config <BUNDLE>/firebase.json --non-interactive --debug --message <APPROVAL_ID>.<RUN>.<ATTEMPT>
```

`--message` ties the log to the run. `<BUNDLE>` is the absolute path that `npm run rules:bundle` prints. The line shows the form that is checked; it is not permission to run it.

## What counts as evidence

- **Creating a ruleset is not activating it.** The create request and the release update are read apart. The created id comes only from a create request, its `200` answer and the CLI's own line, all naming the same id.
- **The activation is this run's** only when there was one update request, for this project's `cloud.firestore`, one `200` answer with the same ruleset and an `updateTime` between the two (below), and the reading afterwards shows exactly that release. Matching rules or a matching time window is not enough.
- **`updateTime` between the request and its answer.** The log cuts its times down to a millisecond, so the limits are: not before the logged millisecond of the update request, and before the millisecond *after* the one of that request's own answer. Outside them the result is `stop`, with `ACTIVATION_NOT_FROM_REQUEST` or `ACTIVATION_AFTER_ANSWER`. The end of the log or of the run is never used instead.
- **Reused ruleset:** the CLI says it skips the upload. The created id is then `null`, with proof.
- **Nothing to do:** the update answer is the release that was read before the run, with the same ruleset and `updateTime`. The limits above do not apply. There is no activation to attribute, and the result can still be complete.
- **Absent is not "none".** When the log ends early, a missing request proves nothing and the result is `stop`.
- A retry, a second request or answer, the CLI's fallback to creating a release, or any write that a rules-only deploy does not need is a `stop`.

The case itself comes from `classifyDeploy` in [deployOutcome.ts](../../scripts/rulesVerify/deployOutcome.ts), used unchanged. `classifier.next` in the output is its answer; `decision` is what this command allows, and it never says to go on.

## What it cannot show

- The files are not signed. Somebody who writes all three can make them agree. Compare `inputSha256` with the hashes the owner and the operator kept.
- `updateTime` is Google's clock and the log has the operator's. There is no tolerance: when the two differ by more than the request took, a correct deploy also stops. A smaller difference cannot be seen. Do not edit a time to make it fit; the owner gets the stop as it is.
- The readings are typed in from `rules:verify`, and the freeze is a statement.
- A database other than `(default)`, another CLI version, sign-in with a user or token, and a run in which the CLI retried a request are not supported. All of them stop.
