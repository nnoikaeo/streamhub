# Closed Accounts Before the Normal Rules Return (E4-T)

After an incident the emergency rules ([ER-1, ER-2](emergency-rules.md)) are replaced by `firestore.rules` again. Those rules check the signature and age of an ID token and, since KR-1 and KR-2, that the profile is active. They never ask Auth whether the account is disabled or the session was revoked. What a token from before the closing can still do, until it expires:

| State | A dashboard under `firestore.rules` |
|---|---|
| Profile off (`isActive: false`), Auth disabled or not | Refused (403) |
| Auth disabled or sessions revoked, profile still active | **Read (200)** |
| Turned off and revoked, then turned on again | **Read (200)**, with the same token |

The account can read its own `users` document in every one of these states. A closed profile alone is therefore no proof: whatever turns it on again gives the old token its access back.

So the normal rules return only when **every** account that is off is proven to have no usable token left. This page describes how the proof is weighed and what can be tested without a real project.

> **Status: offline only.** No account of any real project was read. A pass in these tests is a pass of the logic, not of an account. Nothing here is started by the app, a workflow or a script.

## What is weighed

[closedAccounts.ts](../../scripts/accountEvidence/closedAccounts.ts) takes readings that somebody already made. It has no network code.

| Reading | Needed |
|---|---|
| Closing | `isActive` is `false` and Auth is disabled, both read at one time: Tn |
| Again | The same two flags, read at least 65 minutes after Tn |
| Last token | `lastRefreshTime`, read at least 65 minutes after Tn, and earlier than Tn |
| History | Every change since Tn, read after the wait and not before the flags and the last token. Each explained, and **none that turned the account on**: an explanation does not help there, because a token may have been issued |
| Ways back | The status route, reactivation, a new invitation, the Console and the Admin SDK, each blocked since Tn or earlier and seen so after the wait. It cannot be seen before it was blocked: `since` ≤ `readAt` ≤ the assessment, for every way and **also when no account is on the list** |
| Listener | A test outside production: an open listener ends once its token has expired |
| Rules and API | ER-1 or ER-2 is active, and the server API is closed or proven safe. Rules do not cover the Admin SDK. Both are read after the wait, and so is the proof that no account that is off is missing from the list. That proof is never older than a block, **also when the list is empty** |

What is missing or unclear is `UNKNOWN`, never `PASS`, and so are times that cannot be true together. A state that contradicts, such as an account that is on again, is `FAIL`. One account that is not proven holds everybody back. 65 minutes is one hour for the token and five of margin, a minimum and not proof in itself.

| Decision | When |
|---|---|
| `hold` | Anything is `UNKNOWN` or `FAIL`. The emergency rules stay |
| `synthetic-only` | Nothing is missing except that some of it comes from an emulator or a test project. The verdict is `UNKNOWN` |
| `owner-decision` | Complete, with readings of the real accounts and a listener test on a real test project. Bringing the rules back still needs its own approval |

No limit was decided for how old a reading may be, so none is refused for its age. The result has two ages in seconds, and whoever decides has to look at both: a reading of last week says nothing about today.

| Age | Of what |
|---|---|
| `oldestReading` | The oldest reading that has to hold now: the second flags, the last token, the history, the list of accounts, the ways back, the rules and the API. Not Tn, which is old on purpose |
| `listenerAge` | The listener test. It is of a test project and not of these accounts, so it never hides in the other number |

An age is `null` when a time it needs is missing, not valid or later than the assessment.

An empty list is accepted when it is shown to be complete. Everything that is not about one account still has to hold: the ways back, the listener, the rules and the API. The ways back stop an account from being turned on, not from being turned off. One that is turned off after the list was read is not on it, and only `oldestReading` hints at that.

Whoever types the readings says which project they are of and when the assessment is. This file cannot check either.

The form is checked before anything is weighed. Text in place of `true` or `false`, a kind of change nobody defined or an unknown field is `UNKNOWN` for the whole round.

`lastRefreshTime` has whole seconds. A last token in the same second as Tn is `UNKNOWN`. So is a missing time, because "never" and "not read" look the same.

## Test plan

| What | Where | Proves |
|---|---|---|
| The logic, each reading missing, wrong, early or late | [closedAccounts.test.ts](../../tests/scripts/closedAccounts.test.ts), in `npm test` | The logic, with made-up readings |
| The same readings from the Admin SDK: a token moves the time, a closed account gets none. Under `firestore.rules` an old token is refused while the profile is off, and reads when only Auth is disabled, only the sessions are revoked, or the account is on again | [closedAccounts.emulator.test.ts](../../tests/emulator/closedAccounts.emulator.test.ts), in `npm run test:emulator` | What the emulator does |
| Closed accounts and open listeners under ER-1 and ER-2, and the Admin SDK that ignores both | [emergencySessions.rules.test.ts](../../tests/rules/emergencySessions.rules.test.ts), in `npm run test:rules` | The rules files, on the emulator |
| What `lastRefreshTime` does on real Auth, how exact it is, how soon it moves | Open: needs a real test project and its own approval | – |
| Whether and when a listener ends after its token expired | Open: the same, and more than an hour per run | – |
| Reading every closed account of the real project | Open: needs a reading tool, a credential and its own approval | – |

Until the last three are done, the answer for the real project is `UNKNOWN`.
