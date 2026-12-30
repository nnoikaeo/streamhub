# Emergency Firestore Rules (ER-1, ER-2)

Two rules files that can take the place of `firestore.rules` during an incident. **They are not in use, and nothing deploys them by default.**

| Variant | File | In one line |
|---|---|---|
| `R-new` | [firestore.rules](../../firestore.rules) | Normal use |
| `ER-1` | [er-1.rules](../../rules/emergency/er-1.rules) | The rights of `R-new`, for active accounts only. `R-new` in this repository now asks for the same |
| `ER-2` | [er-2.rules](../../rules/emergency/er-2.rules) | Lockdown: no client writes, and only active admins read |

> **Status: development only.** Tested on the local emulator with made-up data. Neither file was ever deployed to any project. When to use one, and with whose approval, is not decided here. Each use needs the owner's approval for that one deploy.

## Requirements

The expected answers in [emergencyProbes.ts](../../tests/rules/emergencyProbes.ts) come from this table, not from the rules files.

| Id | Requirement |
|---|---|
| ER-REQ-1 | Neither file allows anything that `R-new` refuses |
| ER-REQ-2 | "Active" means that the account's own profile has `isActive` set to the boolean `true`. A missing field, `null`, `"true"`, `1`, a map and a list are not active. No profile is not active |
| ER-REQ-3 | Every signed-in account gets its own `users` document, because sign-in reads it. That is a `get`; it is not a way to list `users` |
| ER-REQ-4 | ER-1: an active account has the rights of its role in `R-new`. No client creates a profile, and `isActive` cannot be changed, added or removed |
| ER-REQ-5 | ER-1: a moderator has the folder scope of `R-new`: the folder, its parent and its grandparent |
| ER-REQ-6 | An account without an active profile reads no invitation, not even its own. ER-2 shows no invitation to anyone |
| ER-REQ-7 | No client deletes a user, dashboard or folder, in a batch or a transaction either |
| ER-REQ-8 | ER-2: an active admin reads `users`, `companies`, `regions`, `folders`, `groups` and `dashboards`. `tags`, `invitations`, `audit-log` and every collection that is not named are closed. In ER-1 the unnamed ones are closed as well |
| ER-REQ-9 | ER-2 refuses every client write. In both files a write gets the same answer as a single request, in a batch or in a transaction |
| ER-REQ-10 | ER-1: the queries the app sends keep working for active accounts, by role |
| ER-REQ-11 | No configuration, script or workflow picks an emergency file by itself, and the rules tools tell the three variants apart |

Both files show an account the invitation to its own address only when the token says that the address is verified. ER-1 has to ask for it because `R-new` does: otherwise it would be the wider one.

Since `R-new` asks for an active profile itself, ER-1 is narrower in two things only: an account without an active profile does not read its own invitation, and a `users` list filtered to oneself is refused to everybody but staff. The app sends neither. While production still has an older `R-new`, the difference is larger: there an account that is not active loses everything but its own profile.

## What rules cannot do

- **They do not apply to the Admin SDK.** The server API uses it and keeps every right it has, under ER-2 too. Closing the API is a separate measure. A test shows this on the emulator.
- **They do not take back what a page has already read.** An open page keeps its data and its cache.
- **They do not end a session or a token.** Turning off an account and ending its sessions are done elsewhere ([Technical Design v2 § PR-1b](../OPERATIONS/technical-design-v2.md#pr-1b-as-built)).
- **They do not close a report that is shared by link**, or one that is already open.
- **They do not separate companies.** As in `R-new`, an active account under ER-1 reads the documents of every company; the app filters them.
- ER-1 does not stop an account that is active and in the wrong hands.

What people see: under ER-2 users and moderators get no dashboards and no lists. Several pages show an empty list instead of an error, because the client service answers a refused read with an empty one.

ER-2 is one file for every approval that names it. The tools cannot see whether the server API is closed at that moment, so an exit code of `rules:verify` or `rules:evidence` says nothing about the API. For an emergency variant, `rules:evidence` says so itself with `CONTAINMENT_NOT_ASSESSED` in its `limits` ([what a good result means](rules-evidence.md#what-a-good-result-means)).

## Choosing the right file

- `firebase.json` names `firestore.rules`. The deploy workflow sends Hosting and Functions only.
- `npm run rules:bundle` and `npm run rules:verify` take `--variant` and the approved commit, tree and blob, all required. The blob of another variant is refused with `BLOB_MISMATCH`, and other active rules with `CONTENT_MISMATCH`. For [`rules:evidence`](rules-evidence.md) an emergency variant needs `purpose: emergency`.
- The bundle always calls its file `firestore.rules`. Tell bundles apart by the hash, never by the file name.
- **While an emergency file is active**, `firebase deploy` from the repository root would replace it with `firestore.rules`. Do not run it then.

## Tests

| Command | What |
|---|---|
| `npm run test:rules` | `emergency.rules.test.ts`: every probe under R-new, ER-2, ER-1 and R-new again. `emergencySessions.rules.test.ts`: accounts and rules that change while a page is open, queued writes, the cache, the Admin SDK. `emergencyMutants.rules.test.ts`: each file broken on purpose |
| `npm test` | [emergencyRules.test.ts](../../tests/config/emergencyRules.test.ts): the form of the files, the default deploy path, and the rules tools with the real files |

The way the emulator runs is described in [firestore-rules-tests.md](firestore-rules-tests.md).

**Not shown by any of this:** how long a deploy takes to reach every server, how production treats an open listener or an old token, how many real accounts have no boolean `isActive`, and what the pages look like in a browser under ER-1 or ER-2.
