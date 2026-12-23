# Effective Access Audit (P0-1 PR-0c)

A read-only report of who can open each dashboard under StreamHub's own
rules, plus the shape of the folder tree. It exists to inform decision D7
(folder depth) and to show what will change when the client moves to the
shared access check in PR-3b ([Technical Design v2](technical-design-v2.md)
§ 4.6, risk V2).

**Production runs are not approved yet (D7).** Until the owner approves one,
the script runs against the local emulator only.

## Run it

```bash
npm run emulators                              # terminal 1 (JDK 21)
npm run audit:access:emulator                  # terminal 2: text summary
npm run audit:access:emulator -- --json        # the same report as JSON
npm run audit:access:emulator -- --ids         # dashboard/folder ids instead of D01/F01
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
  the database straight to it. Nothing is written to disk either: the report
  goes to stdout.
- **Prints no personal data or stored free text.** The report holds counts,
  fixed codes and labels. It never includes a user id, email, name, embed URL,
  token or any stored text value:
  - a dashboard type outside `looker` / `sheet` is shown as `unknown`;
  - dashboards and folders appear as `D01` / `F01`, numbered by id order
    within the run, so a label can change between runs. `--ids` shows their
    ids instead, but never a user id.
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
| `--target production` | `--project <id>`, `--confirm-production-read`, and a service account in `.env.local` for that same project | `CI` or `VITEST` is set, any emulator variable is set, the project is `demo-*`, or the key's `project_id` differs |

There is deliberately no npm script for production.

## What the numbers mean

**Decisions are the server's, on the data as stored.** Each record goes to
`checkDashboardAccess` ([dashboardAccess.ts](../../shared/utils/dashboardAccess.ts))
just as `POST /api/embed/request` passes it: the raw Firestore fields, with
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
  decision allows. That is who can open a dashboard by policy. It is not
  everyone the server lets in today (see the next point). Each user is decided once per dashboard, so a user reached through
  several grants counts once. The code shown (`ADMIN`, `MODERATOR_SCOPE`,
  `DASHBOARD_GRANT`, `FOLDER_GRANT`) is the first rule that matched.
- **Users who are not active** are counted apart, by status:
  - *disabled* (`false`);
  - *missing* (no field);
  - *malformed truthy* (for example `'yes'`);
  - *malformed falsy* (for example `0`).

  Each status shows allowed, denied and undetermined. The route refuses only
  on `!user.isActive`, so a **malformed truthy status gets in today**, even
  though it is not a strict viewer. Its access is reported beside the strict
  counts, never folded into them:
  - per dashboard: *malformed-status allowed*, by role;
  - in the summary: how many such accounts there are, the non-archived cells
    they can open, and the dashboards they reach;
  - in the highlights: dashboards with **no strict viewer** (non-admin, or
    role user) that a malformed-status account of that kind can still open.
- **Every user lands in exactly one bucket per dashboard**: viewer, denied,
  undetermined, or one of the not-active buckets. Tests check that the buckets
  add up for every dashboard.
- **The admin listing is never used to count.** `filterAccessibleDashboards`
  lists every dashboard for an admin, including one they are revoked from.
- **Archived dashboards** are those with a truthy `isArchived`, the way the
  client's lists read it. They are listed separately, not dropped, because
  the embed route does not read `isArchived` yet (C3, fixed in PR-1a). They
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

1. **Default:** run in a window with no permission edits planned, and read the
   start and finish times in the report. If an edit is known to have landed in
   between, run again.
2. **If a consistent snapshot is required:** read the four collections in one
   read-only transaction (`runTransaction(..., { readOnly: true, readTime })`),
   which gives every query the same read time. This changes the adapter from
   *no transaction at all* to *one read-only transaction*, so it would come as
   its own small PR with tests on the emulator. It is not built here.

## Limits

- **StreamHub policy only.** Anyone holding a link-shared Looker report or
  Google Sheet URL can open it on Google's side, whatever this report says
  ([looker-sharing-policy.md](looker-sharing-policy.md)).
- It describes `POST /api/embed/request`. Today the client hides or shows
  dashboards by its own check; *Client vs server* measures that difference.
- `folders.isActive` is counted but does not change access: the server walks
  inactive folders too.

## Before any production run

1. The owner approves the run (D7), with a date and who runs it.
2. **Cost.** The report prints *documents returned* and an *estimated billed
   reads*. The estimate counts one read per document, plus one for each query
   that returns nothing, because Firestore bills a minimum read per query. It
   is an estimate, not an invoice. Expected size:
   - The newest counts are 35 dashboards and 22 folders, from the Production
     Readiness Assessment of 2026-12-23 (as cited in the PR #559 review). An
     older count of 34 dashboards and 13 folders is from 2026-10-07.
   - With users and groups added, a run returns on the order of a hundred
     documents. That is far inside Firestore's free quota of 50,000 reads a
     day. No new production read was made to get these numbers.
3. Run it from the owner's machine with `.env.local`, never from CI. Keep the
   output in the terminal or in a private note, not in the repo. Add `--ids`
   only if a dashboard has to be found.
4. **Known gap:** the production service account can also write. The audit is
   read-only because of its code, not because of IAM. A read-only identity
   (for example `roles/datastore.viewer`) would close that gap. That is an IAM
   change for the owner to decide and is not part of this PR.
