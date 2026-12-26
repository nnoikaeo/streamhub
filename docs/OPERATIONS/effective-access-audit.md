# Effective Access Audit (P0-1 PR-0c, PR-0c.1)

A read-only report of who can open each dashboard under StreamHub's own
rules, plus the shape of the folder tree. It exists to inform decision D7
(folder depth) and to show what will change when the client moves to the
shared access check in PR-3b ([Technical Design v2](technical-design-v2.md)
§ 4.6, risk V2).

**Production is closed, in code and by decision.** PR-0c.1 built the
production path but ships it with no audit identity pinned
(`AUDIT_SA_UNIQUE_ID = null`), so every production invocation is refused
with `AUDIT_IDENTITY_NOT_PINNED`. That includes a preflight. The refusal
comes before stdin is read, before a file is created and before any network
call. No production run is approved. The order from here is in
[§ Production](#production-closed-until-pr-0c2). Until then the script runs
against the local emulator only.

## Run it

```bash
npm run emulators                              # terminal 1 (JDK 21)
npm run audit:access:emulator                  # terminal 2: text summary
npm run audit:access:emulator -- --json        # the same report as JSON
npm run audit:access:emulator -- --ids         # dashboard/folder ids instead of D01/F01 (emulator only)
```

The emulator starts empty, so load synthetic data first. `npm run
seed:emulator` adds accounts only; add your own synthetic dashboards and
folders as needed. `tests/emulator/effectiveAccess.emulator.test.ts` writes
the PR-0b access-matrix fixture into a database of its own and checks the
adapter against it (`npm run test:emulator`).

## What it reads, and what it never does

- **Reads**: `users`, `groups`, `folders` and `dashboards`, one query each,
  through `select()` on the fields listed in
  [readOnlySource.ts](../../scripts/audit/readOnlySource.ts). No field list
  names an embed URL, email or name, so Firestore never returns them. The
  lists are checked at load time and by tests.
- **Writes nothing.** Only `firestoreSource` touches Firestore, and it calls
  `collection().select().get()` and nothing else. One test runs it against a
  fake that throws on every write method. Another checks that the CLI passes
  the database straight to it. On the emulator nothing is written to disk:
  the report goes to stdout. A production run writes one report file, and only
  through [reportFile.ts](../../scripts/audit/reportFile.ts) (see
  [§ Production](#production-closed-until-pr-0c2)).
- **Prints no personal data or stored free text.** The report holds counts,
  fixed codes and labels. It never includes a user id, email, name, embed URL,
  token or any stored text value:
  - a dashboard type outside `looker` / `sheet` is shown as `unknown`;
  - dashboards and folders appear as `D01` / `F01`, numbered by id order
    within the run, so a label can change between runs. On the emulator
    `--ids` shows their ids instead, but never a user id. Production refuses
    `--ids`.
  - A failure prints a message only if the audit wrote it. Any other error is
    cut to its name and code, because a Firestore message or a JSON parse
    message can quote data. Only names and codes on an allowlist are shown;
    any other value is replaced by `Error` or `code withheld`
    ([cliError.ts](../../scripts/audit/cliError.ts)).
  - A refusal never repeats what was typed or set. That covers an unknown
    argument or target, a project id and an emulator host. The message names
    the rule instead.

## Guards

[auditTarget.ts](../../scripts/audit/auditTarget.ts) decides before any SDK
starts. There is no default target.

| Target | Needs | Refused when |
|---|---|---|
| `--target emulator` | A `demo-*` project, loopback Firestore and Auth hosts (from `.env.emulator`), and hosts that answer as the emulators | Anything else, including a real project id |
| `--target production` | `--project streamhub-1c27a`, `--confirm-production-read`, `--json`, and either `--out <file>` or `--preflight` (not both) | `--ids`; a flag given twice; any other project or a `demo-*` one; `CI` or `VITEST` set; any emulator variable set; any variable that could change the credential, endpoint, certificate, proxy or preloaded code (`PRODUCTION_FORBIDDEN_VARS` in [auditTarget.ts](../../scripts/audit/auditTarget.ts), both spellings of `GOOGLE_APPLICATION_CREDENTIALS` included); `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT` naming another project |

Passing these guards is not permission to run: the identity check comes next
and refuses everything in PR-0c.1. A refusal means stop and report.
**Clearing a variable to get past a guard (`env -u …`) is against the
runbook.** There is deliberately no npm script for production. Production
never reads `.env.local`.

## What the numbers mean

**Decisions are the server's, on the data as stored.** Each record goes to
`checkDashboardAccess` ([dashboardAccess.ts](../../shared/utils/dashboardAccess.ts))
just as the embed routes pass it: the raw Firestore fields, with
nothing normalised. A malformed field therefore gives the answer the server
would give. For example:

- a string `assignedModerators` or `direct.users` matches by substring;
- a truthy non-boolean `inheritPermissions` inherits;
- a string `company` grants nobody, because the server checks `Array.isArray`.

Such records are counted under *Anomalies → malformed*, and every cell decided
on one is counted in the dashboard's *on malformed data* column. That lets a
reader tell a server quirk from the intended policy. A check that throws is
**undetermined**, never allowed or denied.

- **Strict viewers** are users with `isActive === true` whom the view
  decision allows. That is who can open a dashboard by policy, archive aside.
  Each user is decided once per dashboard, so a user reached through
  several grants counts once. The code shown (`ADMIN`, `MODERATOR_SCOPE`,
  `DASHBOARD_GRANT`, `FOLDER_GRANT`) is the first rule that matched.
- **Users who are not active** are counted apart, by status:
  - *disabled* (`false`);
  - *missing* (no field);
  - *malformed truthy* (for example `'yes'`);
  - *malformed falsy* (for example `0`).

  Each status shows allowed, denied and undetermined. That is the **view
  decision**, which does not read the status at all.
- **A malformed truthy status** is an inventory of bad data. Whether such an
  account really gets in depends on the version of the embed routes:

  | Version | The embed routes let in | A malformed truthy status |
  |---|---|---|
  | Before PR-1a (`main` at `f3ffecc`) | anyone not refused by `!user.isActive` | gets in |
  | With PR-1a (`develop` from `fb982d6`) | `isActive === true` only | 403, no token, no redirect |

  On 2026-12-26 PR-1a (#567) is merged into `develop` and not released: `main`
  does not have it, and production was not inspected. The report cannot tell
  which version is deployed, so read these numbers against the table. PR-1a
  changes how the numbers are described, not how they are computed. They stay
  beside the strict counts, never folded into them:
  - per dashboard: *malformed-status allowed*, by role;
  - in the summary: how many such accounts there are, the non-archived cells
    the view decision allows them, and the dashboards those cells reach;
  - in the highlights: dashboards with **no strict viewer** (non-admin, or
    role user) where the view decision allows a malformed-status account of
    that kind.
- **Every user lands in exactly one bucket per dashboard**: viewer, denied,
  undetermined, or one of the not-active buckets. Tests check that the buckets
  add up for every dashboard.
- **The admin listing is never used to count.** `filterAccessibleDashboards`
  lists every dashboard for an admin, including one they are revoked from.
- **Archived dashboards** are those with a truthy `isArchived`, the way the
  client's lists read it. They are listed separately, not dropped, because
  the view decision does not read `isArchived`. With PR-1a the embed routes
  open them for active admins only; before it, for anyone with access. They
  are left out of the per-user counts, the highlights and the client
  comparison.
- **Strict viewer status per dashboard** is shown for non-admins and for the
  `user` role. It is `HAS_VIEWERS` when anyone is allowed. Otherwise it is
  `UNDETERMINED` if any relevant cell is undetermined, and `NO_VIEWERS` only
  when every relevant cell was decided. The *no viewer* lists hold only
  confirmed cases; undetermined ones are listed beside them.
- **Per user**: how many non-archived dashboards each active user can open,
  by role. A user with any undetermined cell is left out of the distribution
  and counted as *incomplete*, never as a user who can open nothing.
- **Expiry values** are sorted into past, future and invalid (unreadable).
  The server treats an invalid expiry as no expiry, so it does not deny. It is
  flagged as an anomaly.
- **Folder cycle**: dashboards under a cycle are denied to non-admins with
  `FOLDER_CYCLE` (approved 2026-12-23). They are also reported as bad data.
- **Client vs server** compares today's browser check
  (`FirestoreService.canAccessDashboard`) with the server, for every active
  user × non-archived dashboard. The cells always add up to that product.
  - Cells are written client/server: `ALLOW/ALLOW`, `DENY/DENY`, `ALLOW/DENY`
    (the client shows a dashboard the server will refuse), `DENY/ALLOW` (the
    client hides one the server would open) and `HANG` (the client's
    moderator walk would loop on a cycle).
  - `UNDETERMINED` means either side could not be decided.
  - The client is not run. [clientModel.ts](../../scripts/audit/clientModel.ts)
    is built from the shared module and pinned to the real client, cell by
    cell, in [firestoreServiceAccess.test.ts](../../tests/composables/firestoreServiceAccess.test.ts).
  - On malformed data the model covers one shape: a string `company`, which
    the client matches with `String.includes` while the server refuses it.
    Any other malformed shape is `UNDETERMINED` rather than a guess.
- **Folder integrity** reports:
  - self-parents, folders on a cycle and folders below one, and missing
    parents. A parent link of the wrong type (`false`, `0`, a number, an
    object) names no folder, so it counts as missing;
  - depth, read by **structure**, not by the server's walk. Only an empty
    link (`null`, no field, `''`) is a root. A folder whose chain does not
    reach a root has no depth and is counted as undetermined, and so are all
    its descendants. Example: the server walks `parentId || null`, so it
    treats `false` as a root for access. The integrity report shows the same
    folder as a missing parent with an unknown depth, and its dashboards as
    `malformed-ancestor`. Known depths, undetermined depths and subtree sizes
    always add up to the folder count. No maximum depth is enforced (D7);
  - the height, folder count and dashboard count of each root's subtree;
  - dashboards with no folder, or with a folder that does not exist;
  - moderator assignments to missing users, to non-moderators or to inactive
    accounts. An assignment *also made above* counts only against real
    ancestors: a folder is never its own ancestor. On a cycle the redundancy
    is undetermined, and an assignment list that is not a list is not
    counted.

## Snapshot consistency

The four collections are read **one query after another, not as one
snapshot**. If a grant, a folder move or a status changes while the audit
runs, the report can combine the state before and after the change. The
report prints when the reads started and finished, and when each collection's
query returned.

On the emulator, and for a production run in a quiet window, the reads take
well under a second. Before D7 the proposal is:

1. **Default (accepted as F8):** run in a window with no permission edits
   planned, and read the start and finish times in the report. If an edit is
   known to have landed in between, mark the result as possibly
   inconsistent. **Do not run again** without a new owner approval (D7-A).
2. **If a consistent snapshot is required:** read the four collections in one
   read-only transaction (`runTransaction(..., { readOnly: true, readTime })`),
   which gives every query the same read time. This changes the adapter from
   *no transaction at all* to *one read-only transaction*, so it would come as
   its own small PR with tests on the emulator. It is not built here.

## Limits

- **StreamHub policy only.** Anyone holding a link-shared Looker report or
  Google Sheet URL can open it on Google's side, whatever this report says
  ([looker-sharing-policy.md](looker-sharing-policy.md)).
- It counts the view decision, which does not read `isArchived`. With PR-1a the
  embed routes check the archive after it and open an archived dashboard for
  active admins only, so archived dashboards are listed apart.
- It describes `POST /api/embed/request`. Today the client hides or shows
  dashboards by its own check; *Client vs server* measures that difference.
- `folders.isActive` is counted but does not change access: the server walks
  inactive folders too.

## Production (closed until PR-0c.2)

Built in PR-0c.1, after three review rounds (F12–F27). The design and its
evidence are in [Technical Design v2 § PR-0c.1](technical-design-v2.md#pr-0c1-as-built).
**None of the steps below is approved yet.**

### Order of approvals

1. **PR-0c.1** (this code): the production path, closed.
2. **D7-A0** (executed 2026-12-24): the owner created the service account
   `streamhub-audit-ro` in the Console, with no key and no role binding, and
   disabled it. Codex reviewed the evidence: pass with observations, which
   stay open until the assessment before D7-A closes them
   ([Technical Design v2 § D7-A0](technical-design-v2.md#d7-a0-result)).
3. **PR-0c.2a** (merged 2026-12-24, #561; tests only): the real CLI and wrapper are tested in isolated
   clones that force each identity state, under a network guard, so no test
   depends on what is pinned here. **PR-0c.2b** (configuration PR) then pins
   the unique ID in
   [productionIdentity.ts](../../scripts/audit/productionIdentity.ts), with
   the docs. Production is open in code from then on — which approves
   nothing by itself. Before D7-A the owner decides on a read-only security
   assessment (inherited access to the account, the IAM Credentials logs).
4. **D7-A**: the owner approves one run. The approval covers the IAM
   bindings and their time window, the preflight, one run at a named commit,
   where the report is kept, and taking the access away afterwards.
5. **D7-B**: after reading the result, the owner decides the maximum folder
   depth. If a folder cycle is found, Technical Design v2 (the known-issue
   line on the skipped client tests) applies: those tests run for real before
   PR-3b.

### Credential: a 900-second token on stdin, nothing else

- The audit runs as `streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com`.
  It reads the database through `roles/datastore.viewer`, conditioned on the
  `(default)` database and on a time window. The owner gets
  `roles/iam.serviceAccountTokenCreator` on that one account, for the same
  window. There is **no key**.
- [run-production-audit.sh](../../scripts/run-production-audit.sh) first
  asks [audit-identity-check.ts](../../scripts/audit-identity-check.ts),
  which reads the same `pinnedIdentity()` as the CLI. While no identity is
  pinned, the wrapper refuses with `AUDIT_IDENTITY_NOT_PINNED` before it
  creates any directory or calls gcloud. No flag or variable changes this.
  Otherwise it logs in to gcloud inside a fresh `mktemp -d` directory
  (mode 700). That keeps the owner's own gcloud login and ADC untouched. It
  then pipes
  `gcloud auth print-access-token --impersonate-service-account=… --lifetime=900`
  into the audit. The token is never in argv, the environment or a file.
- The audit proves the token before using it
  ([tokenCheck.ts](../../scripts/audit/tokenCheck.ts)). tokeninfo must give:
  - the account's email, verified. A token with no email is refused even when
    `azp` matches, because a delegated user token looks like that;
  - `azp`, and `aud`/`sub` when present, equal to the pinned unique ID;
  - more than 150 s and at most 900 s left, with `exp` consistent;
  - the scopes `userinfo.email` and `cloud-platform`.

  Every answer is parsed with duplicate keys refused
  ([strictJson.ts](../../scripts/audit/strictJson.ts)). After tokeninfo, the
  project's `testIamPermissions` must grant none of the write permissions.
  That check is defence in depth only.
- Firestore receives exactly that token
  ([productionAuth.ts](../../scripts/audit/productionAuth.ts),
  [productionFirestore.ts](../../scripts/audit/productionFirestore.ts)). It is
  given an `auth` object of its own and never looks anywhere else for a
  credential: not `GOOGLE_APPLICATION_CREDENTIALS` in either spelling, not
  the gcloud file, not the metadata server. The client also skips the gRPC
  DNS TXT lookup.
- `tests/scripts/productionTransport.test.ts` checks this offline. It runs
  the real modules against a local TLS gRPC endpoint, refuses every other
  connection before it is made, and plants decoy ADC files. Each RPC must
  carry exactly one `authorization` value, the validated token. Negative
  controls cover a wrong token, a missing header and a duplicate header.
- `tests/scripts/productionIsolated.test.ts` runs the real CLI and the real
  wrapper in isolated git clones — one forced unpinned, one with a synthetic
  pin — under a fail-closed network guard
  ([netGuard.mjs](../../tests/scripts/fixtures/netGuard.mjs), its own
  controls in `netGuard.test.ts`). With the synthetic pin the CLI stops at
  stdin, before tokeninfo; every gcloud is a fake; every case requires zero
  network attempts.

### Order of one run

Each step runs only if all before it passed:

1. identity pinned;
2. clean git tree (its SHA goes in the report);
3. report file created;
4. token read from stdin;
5. tokeninfo;
6. testIamPermissions;
7. Firestore reads;
8. the Firestore client shut down, still under the deadline;
9. the runtime-binding check: the SDK touched nothing but the bound
   credential, and asked for headers;
10. the report written.

`--preflight` stops after step 6, before any Firestore read, and writes no
file.

### The report file

- `--out` must be an absolute `.json` path outside the repository. Its
  directory must exist, belong to you, have mode 700 and not be a link.
- The file is created as `<out>.partial` with `O_EXCL|O_NOFOLLOW`, mode 0600,
  under umask 077. When the run ends it becomes `<out>`, through link(), so
  an existing file is never replaced.
- An existing `<out>` or `<out>.partial` refuses the run.
- The status is `complete`, or `failed` with its `stage` and a fixed `code`.
- If the report itself cannot be written, the run ends with
  `REPORT_WRITE_FAILED` at stage `WRITE`. That covers a failed write, fsync
  or link. There is then **no report and no failure record**, and the
  message says so. The `.partial` stays behind as the sign of an incomplete
  run. No path and no raw error is shown, nothing is queried again, and
  nothing is overwritten.
- If the report is published but its `.partial` cannot be removed, the run
  ends with `REPORT_PARTIAL_CLEANUP_FAILED` and exit 1. The message says the
  report exists and the run is incomplete. That holds for a complete report
  (stage `WRITE`) and for a failure record, which keeps its own stage and
  code. The report is not overwritten, nothing is queried again, and the
  leftover file makes the next run refuse.
- The `identity` block keeps three things apart:
  - `expectedPrincipal`: the pinned account;
  - `validatedPrincipal`: what tokeninfo confirmed;
  - `runtimeBinding`: header calls, SDK writes, and refused accesses, which
    must be none.

  `serverConfirmed` is `not-collected` unless the owner turns on Firestore
  Data Access logs for the window.
- **Cost** is an estimate: about one billed read per document returned, at
  least one per query. The free quota is shared with production traffic and
  is not guaranteed to cover the run.

### Retries and the timeout

- One CLI invocation is one attempt; the audit never retries.
- Inside one query, the Firestore SDK can resend a request.
  - Measured offline: a `PERMISSION_DENIED` that arrives before any response
    is sent three times in all. The client received status 7 with the
    server's trailer.
  - The cause is google-gax's `retry-request` (`noResponseRetries: 2`), which
    ignores the status code. It is not RunQuery's retry codes.
- The **120 s** deadline covers every asynchronous step, the Firestore
  client's shutdown included. The client is shut down *before* the report is
  written:
  - a shutdown that hangs ends as `TIMEOUT` at stage `FIRESTORE_SHUTDOWN`;
  - one that fails ends as `SHUTDOWN_FAILED`.

  Both are recorded as failures, and the data is not published (fail
  closed).
- A timeout, Ctrl-C (SIGINT) or SIGTERM writes the failure record before
  exit: `TIMEOUT` / `INTERRUPTED`, exit 1 / 130 / 143.
- **Limit:** a timer cannot interrupt synchronous work. Each git call has
  its own 10 s timeout. The analysis and the report write with its fsync are
  local and short, but a stuck disk could hold an fsync past the deadline;
  the deadline does not cover that.

### Stop rules

- **The run is incomplete** if any of these is true. Then report only the
  `stage` and `code`, and **never rerun without a new approval**:
  - the exit code is not 0;
  - `<out>` is missing, empty or not valid JSON;
  - a `.partial` remains, as after a kill or a power cut;
  - `status` is not `complete`.
- A guard refusal means stop. Do not change the environment to get past it.
- The wrapper reports `AUDIT_RESULT` and `CLEANUP_RESULT` apart.
  `CLEANUP INCOMPLETE` is never hidden. It exits non-zero even when the
  audit succeeded: 70 in that case, otherwise the audit's own code. See
  [§ Cleanup incomplete](#cleanup-incomplete).
- If an earlier `streamhub-audit.*` directory is found in `$TMPDIR`, the
  wrapper stops and deletes nothing.

### Cleanup incomplete

The wrapper deletes its gcloud directory only after the login stored there
was revoked, or when no login was stored at all. It identifies the directory
by inode, owner and a random marker file, and checks all three again after
revoke. After writing the marker it writes nothing into the directory: the
pipeline's result comes back as an exit code, not a file.

- **Revoke failed:** the directory is **kept**, mode 700, because the login
  can only be revoked from it. The wrapper prints its path and this command:

  ```bash
  CLOUDSDK_CONFIG="<kept directory>" gcloud auth revoke --all && rm -rf -- "<kept directory>"
  ```

  Run it as printed. If revoke keeps failing, remove *Google Cloud SDK* under
  Google Account → Security → Third-party connections, then delete the
  directory. Until the directory is gone, the next wrapper run stops at the
  earlier-directory check, so a rerun cannot happen by accident. A rerun
  still needs a new approval.
- **Directory swapped during the run** (a different inode, owner or random
  marker file — the marker matters because a recreated directory can get the
  old inode back): the wrapper revokes nothing, deletes nothing and writes
  nothing into it. Inspect it by hand.
- **Directory swapped while revoke ran:** the wrapper does not delete or
  change it (`dir=not touched (it changed during revoke)`). Inspect it by
  hand.
- **When the identity check failed, it comes first.** The wrapper then never
  prints a revoke or `rm` command for that path, even if revoke also failed.
  It reports both states. If this run's login was not revoked, or the revoke
  failed, the wrapper says that where the login is now cannot be confirmed.
  Remove *Google Cloud SDK* under Google Account → Security → Third-party
  connections, and inspect the path by hand. The recovery command above is
  printed only when the directory is still verified as this run's own.
- **Directory could not be removed** after a successful revoke: delete it by
  hand.

### Before the run (owner, under D7-A)

1. Check the bindings with Policy Troubleshooter, on the database resource
   `//firestore.googleapis.com/projects/streamhub-1c27a/databases/(default)`.
   For the audit SA:
   - `datastore.entities.get` / `.list`: granted inside the window, not
     after it;
   - `datastore.entities.create` / `update` / `delete` and
     `datastore.databases.update` / `export` / `import`: not granted.

   For the owner, `iam.serviceAccounts.getAccessToken` on the SA: granted
   inside the window only. Any unclear or `UNKNOWN` result means stop. Keep
   the results outside the repository.
2. Confirm the SA has no user-managed key.
3. Run `bash scripts/run-production-audit.sh preflight`, then, once,
   `bash scripts/run-production-audit.sh run <absolute path>/effective-access-<date>.json`
   from a clean checkout of the approved commit.
4. Afterwards, remove both bindings and disable the account.
