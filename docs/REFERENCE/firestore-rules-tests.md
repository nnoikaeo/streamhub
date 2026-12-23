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
with the rules switched off.

[workflows.test.ts](../../tests/config/workflows.test.ts) keeps the CI exception narrow:

- Only `rules-emulator.yml` may install `firebase-tools`, and only with an exact version.
- No pull request workflow calls the `firebase` CLI directly.
- Every npm script a pull request workflow runs either leaves Firebase alone, or is
  `firebase emulators:exec … --project demo-*` with no `deploy`, `hosting:`, `functions:`, `--token` or
  `login`.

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

[r0Matrix.rules.test.ts](../../tests/rules/r0Matrix.rules.test.ts) runs every collection × `get`,
`list`, `create`, `update` and `delete` × every principal against the rules **as they are today**.
[r0Scenarios.rules.test.ts](../../tests/rules/r0Scenarios.rules.test.ts) adds the paths that need a
particular payload. The expected values live in [matrix.ts](../../tests/rules/matrix.ts).

**A passing baseline is not an endorsement.** Each cell that is wider than it should be carries a
known-risk code in its test name, and each cell that P0-1 plans to change for another reason carries a
change code. The R1 pull request flips those expectations, so its diff shows exactly which cells moved.

| Code | Known risk in R0 |
| --- | --- |
| KR-1 | Reads need only a signed-in account. No profile, a deleted profile or a disabled one still reads `folders`, `dashboards`, `companies`, `regions`, `groups` and `tags` |
| KR-2 | `isAdmin()` / `isModerator()` / `isAdminOrMod()` read `role` only. A disabled admin or moderator keeps its writes and its privileged reads |
| KR-3 | Dashboard docs carry `lookerEmbedUrl` / `sheetEmbedUrl`, so every reader gets every embed URL |
| KR-4 | A moderator creates a dashboard in any folder, and a sub-folder under any parent |
| KR-5 | Every moderator reads every user profile (emails) across companies |
| KR-6 | `isManagedFolder` stops at the grandparent, while the server's `managesFolder` walks the whole chain |
| KR-7 | A moderator moves what it manages out of its scope, changes who moderates a folder, or makes a dashboard public |

| Code | Planned change |
| --- | --- |
| CH-1 | Client writes to `dashboards` and `folders` move to server routes. R1 denies them for everyone |
| CH-2 | `users` delete from the client: #540, or a temporary closure while #540 is open |
| CH-3 | Reading an invitation by one's own email. No client uses it, because the accept page calls the API |

The roadmap tracks the P0-1 work these codes feed into:
[roadmap.md § Phase 12](../OPERATIONS/roadmap.md#phase-12-go-live-readiness--security--operations).

## Proving the tests can fail

A green run on the first try proves nothing on its own. When the baseline was written (2026-12-23),
two lines of `firestore.rules` were changed locally and never committed:

1. `dashboards` read went from `isSignedIn()` to `isAdmin()`.
2. `users` update went from `isActiveAdmin()` to `isAdmin()`.

The run failed 21 tests: 19 dashboard reads and 2 disabled-admin user updates. That matches the
change exactly. The file was then restored.
