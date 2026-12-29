# Firestore rules tests on the emulator

`firestore.rules` is tested against the real Firestore emulator with
[`@firebase/rules-unit-testing`](https://firebase.google.com/docs/rules/unit-tests). This
complements the text checks in `tests/config/*Rules.test.ts`. Those pin what the file says.
These tests pin what the emulator actually lets through.

- **Run locally:** `npm run test:rules`. It needs JDK 21 on `PATH` (`brew install openjdk@21`, keg-only:
  `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"`) and the Firebase CLI.
- **Run in CI:** [rules-emulator.yml](../../.github/workflows/rules-emulator.yml) runs on every pull
  request. It has no secrets, uses a pinned CLI and runs the emulator only.
- **Not in `npm test`.** That suite needs no Java and no emulator.

## How it runs

`npm run test:rules` is `firebase emulators:exec --only firestore --project demo-streamhub` around
`vitest run --config vitest.rules.config.ts`. A `demo-*` project is one Firebase never creates, so the
emulator cannot reach a real project. [harness.ts](../../tests/rules/harness.ts) also refuses a
`FIRESTORE_EMULATOR_HOST` that is not loopback and a `GCLOUD_PROJECT` that is not `demo-*`. Before every
test it wipes the emulator and writes the fixture set ([fixtures.ts](../../tests/rules/fixtures.ts))
with the rules switched off. The rules are `firestore.rules` unless a test names an emergency variant
([emergency-rules.md](emergency-rules.md)).

[harness.ts](../../tests/rules/harness.ts) gets its target from
[emulatorTarget.ts](../../tests/rules/emulatorTarget.ts). That guard refuses a missing variable, a host
that is not loopback, a port outside 1–65535 and a project that is not `demo-*`. Its refusals are unit
tested in `npm test` ([rulesEmulatorGuard.test.ts](../../tests/config/rulesEmulatorGuard.test.ts)),
because the emulator run itself never exercises them.

[workflows.test.ts](../../tests/config/workflows.test.ts) keeps the CI exception narrow:

- Only `rules-emulator.yml` may install `firebase-tools`, and only with an exact version.
- No pull request workflow calls the `firebase` CLI directly.
- Every npm script a pull request workflow runs either leaves Firebase alone, or is
  `firebase emulators:exec … --project demo-*` with no `deploy`, `hosting:`, `functions:`, `--token` or
  `login`.

**What those workflow tests are, and are not.** They are regression guardrails over the workflow
*text*. They catch a change that adds `secrets.`, a deploy or a Firebase CLI call to a pull request
workflow. They cannot see repository settings, and they are not what keeps production safe. That rests
on GitHub itself:

- the `production` environment only deploys from `main`
- the deploy credentials live in that environment, not in repository secrets
- `pull_request` workflows get no secrets

If those settings change, these tests stay green.

## Principals

| Id | Account |
| --- | --- |
| `anon` | Not signed in |
| `no_profile` | Signed in with Google, no `users` doc (never invited) |
| `deleted` | Signed in, profile deleted, uid still named in a group and a folder |
| `user_disabled` · `mod_disabled` · `admin_disabled` | Profile with `isActive: false` (the disabled moderator is still assigned to `f_mod`) |
| `user` | Active user |
| `mod_in` | Active moderator assigned to `f_mod` |
| `mod_out` | Active moderator assigned to `f_other` only |
| `admin` | Active admin |

## R0 baseline

> **Changed when KR-1 and KR-2 were closed:** every read and every role now needs an active profile. 88
> matrix cells moved to deny: 60 reads of the six collections by the five principals without one, and 8 reads and 20
> writes of the disabled admin and moderator. No cell of an active account moved, and none moved to allow. **The file in this repository says so; production does only after the
> rules are deployed** ([deployment.md](../OPERATIONS/deployment.md)).
>

> **Changed by PR-A2:** `delete` on `users`, `dashboards` and `folders` is now denied to every principal. Before,
> it was allowed to `admin` on all three, to `admin_disabled` on dashboards and folders, to `mod_in` on both, and to
> `mod_disabled` on dashboards. Those 8 cells flipped to deny and lost their KR-2, CH-1 and CH-2 tags. The scenario
> "`mod_out` creates a sub-folder in somebody else's folder and then deletes it" now ends in a refusal. No other
> expectation moved with that PR.

[r0Matrix.rules.test.ts](../../tests/rules/r0Matrix.rules.test.ts) runs every collection × `get`,
`list`, `create`, `update` and `delete` × every principal against the rules **as they are today**.
[r0Scenarios.rules.test.ts](../../tests/rules/r0Scenarios.rules.test.ts) adds the paths that need a
particular payload. [hardDelete.rules.test.ts](../../tests/rules/hardDelete.rules.test.ts) covers the closed deletes:
every principal against every user, folder and dashboard, empty folders, and batches and transactions, which must be
refused whole with nothing changed. The expected values live in [matrix.ts](../../tests/rules/matrix.ts).

**A passing baseline is not an endorsement.** Each cell that is wider than it should be carries a
known-risk code in its test name, and each cell that P0-1 plans to change for another reason carries a
change code. A pull request that closes one flips those expectations, so its diff shows exactly which cells moved.

| Code | Known risk in R0 | Closed by |
| --- | --- | --- |
| KR-1 | *Closed in the file.* Reads needed only a signed-in account, so no profile, a deleted profile or a disabled one read `folders`, `dashboards`, `companies`, `regions`, `groups` and `tags` | `isActive()` in every read. `users/{self}` stays readable for any signed-in account, because sign-in and invitation acceptance depend on it |
| KR-2 | *Closed in the file.* `isAdmin()` / `isModerator()` / `isAdminOrMod()` read `role` only, so a disabled admin or moderator kept its writes and its privileged reads | `isActive()` in both role helpers. The server routes that checked role only (`/api/audit*`, `/api/health`) were closed by PR-1a |
| KR-3 | Dashboard docs carry `lookerEmbedUrl` / `sheetEmbedUrl`, so every active account gets every embed URL, whatever its company | **The migration**: the fields leave the docs |
| KR-4 | A moderator creates a dashboard in any folder, and a sub-folder under any parent | R1, which denies client writes, together with the server write routes, which check scope |
| KR-5 | Every moderator reads every user profile (emails) across companies. Pinned with a second, made-up company `XCO` | **B**: a scoped users API, then R2 |
| KR-6 | `isManagedFolder` stops at the grandparent, while the server's `managesFolder` walks the whole chain | R1 and the server routes: moderator writes leave the rules. Depth is D7 |
| KR-7 | A moderator moves what it manages out of its scope, changes who moderates a folder, or makes a dashboard public | R1 and the server field whitelist: grants are admin-only (D4), and moderators cannot move folders or edit inheritance and restrictions (D5) |

| Code | Planned change |
| --- | --- |
| CH-1 | Client creates and updates of `dashboards` and `folders` move to server routes. R1 denies them for everyone. Until then an overwrite with an empty document still passes, and so does a delete plus re-create in one batch, which the rules judge as an overwrite |
| CH-2 | Done by PR-A2: `users` delete from the client is closed. #540 itself is still open. The code is not reused |
| CH-3 | Reading an invitation by one's own email. It needs a verified address in the token, `email_verified` as the boolean `true`. No client uses it, because the accept page calls the API, so the read can be closed altogether |

The roadmap tracks the P0-1 work these codes feed into:
[roadmap.md § Phase 12](../OPERATIONS/roadmap.md#phase-12-go-live-readiness--security--operations).

## Accounts without an active profile

[activeProfile.rules.test.ts](../../tests/rules/activeProfile.rules.test.ts) asks every probe of the emergency tests under
four files: `firestore.rules`, the same file with `isActive()` asking for a sign-in only (what it was before), ER-1 and
ER-2. "Active" is the boolean `true` in the account's own `users` doc:

| Profile | Rules | Client at sign-in | Server |
| --- | --- | --- | --- |
| `isActive: true` | Active | Let in | Active |
| `isActive: false` | Not active | Refused | Refused |
| No `isActive`, `null`, `"true"`, `1`, a map, a list | Not active | **Let in**, then sees empty lists or pages that do not load | Refused |
| No profile | Not active | Asked for an invitation | Refused |
| Active, with no role or a role that is not one of the three words | Active, without a role's powers | Let in | Active, without a role's powers |

The third row is the one that people would notice. The client refuses only the value `false`. Most pages then show
an empty list, because the service answers a refused read with one. Pages that load through `useAdminResource`, such as the
admin overview, fail to load instead. The fix is a correct `isActive` in the profile, not a wider rule. Whether such profiles
exist has to be known before the rules are deployed.

What an account that is not active still gets: its own `users` doc, and an invitation to the address in its token (CH-3). The rule
does not ask whether that address is verified. That was so before, ER-1 closes it, and the server routes do ask.

## Proving the tests can fail

A green run on the first try proves nothing on its own. When the baseline was written (2026-12-23),
two lines of `firestore.rules` were changed locally and never committed:

1. `dashboards` read went from `isSignedIn()` to `isAdmin()`.
2. `users` update went from `isActiveAdmin()` to `isAdmin()`.

The run failed 21 tests: 19 dashboard reads and 2 disabled-admin user updates. That matches the
change exactly. The file was then restored.

The second, made-up company was added afterwards to pin KR-5 directly. This time the `users` read rule
was changed locally from `isAdminOrMod()` to `isAdmin()`. Exactly 9 tests failed: the 6 moderator
`get`/`list` matrix cells and the 3 cross-company moderator scenarios. The file was then restored.

For PR-A2 (2026-12-26) the `dashboards` delete rule was reopened locally as `if isAdmin()`. Exactly 5 tests failed: the
two admin matrix cells, the two admin runs over every document, and the batch that mixes a tag delete with a dashboard
delete. The file was then restored.

For KR-1 (2026-12-29) the new expected values were run against the rules as they were before. 95 of 524 failed: the 88 matrix
cells that moved to a refusal, 6 scenarios and 1 overwrite by a disabled admin.

Counts for `firestore.rules`: 583 emulator cases (450 matrix cells, 52 scenarios, 22 hard-delete cases and 59 for the
active profile) in `npm run test:rules`, plus 32 guard unit tests in `npm test`. The emergency rules have their own cases in the same command:
[emergency-rules.md § Tests](emergency-rules.md#tests).
