# Effective Access Audit (P0-1 PR-0c)

A read-only report of who can open each dashboard under StreamHub's own
rules, plus the shape of the folder tree. Built for decision D7 (folder depth)
and for checking what will change when the client moves to the shared access
check in PR-3b ([Technical Design v2](technical-design-v2.md) § 4.6, risk V2).

**Production runs are not approved yet (D7).** Until the owner approves one,
the script runs against the local emulator only.

## Run it

```bash
npm run emulators                              # terminal 1 (JDK 21)
npm run audit:access:emulator                  # terminal 2: text summary
npm run audit:access:emulator -- --json        # the same report as JSON
npm run audit:access:emulator -- --ids         # dashboard/folder ids instead of D01/F01
```

The emulator starts empty. Load synthetic data first, for example
`npm run seed:emulator` (accounts only) or your own synthetic dashboards and
folders. `tests/emulator/effectiveAccess.emulator.test.ts` writes the PR-0b
access-matrix fixture into a database of its own and checks the adapter
against it (`npm run test:emulator`).

## What it reads, and what it never does

- **Reads**: `users`, `groups`, `folders` and `dashboards`, once each, through
  `select()` on the fields in
  [readOnlySource.ts](../../scripts/audit/readOnlySource.ts). Embed URLs,
  emails and names are not in any field list, so Firestore never returns them.
  The field lists are checked at load time and by tests.
- **Writes nothing.** The only code that touches Firestore is
  `firestoreSource`, which calls `collection().select().get()` and nothing else.
  A test runs it against a fake that throws on every write method, and another
  checks that the CLI passes the database straight to it. Nothing is written
  to disk: the report goes to stdout.
- **Prints no personal data.** The report holds counts and labels. It never
  includes a user id, email, name, embed URL or token. Dashboards and folders
  appear as `D01`/`F01`, numbered by id order within the run (so a label can
  change between runs), unless `--ids` is given. `--ids` never prints a user id.

## Guards

[auditTarget.ts](../../scripts/audit/auditTarget.ts) decides before any SDK
starts. There is no default target.

| Target | Needs | Refused when |
|---|---|---|
| `--target emulator` | `demo-*` project, loopback Firestore and Auth hosts (from `.env.emulator`), and hosts that answer as the emulators | anything else, including a real project id |
| `--target production` | `--project <id>`, `--confirm-production-read`, and a service account in `.env.local` for that same project | `CI` or `VITEST` is set, any emulator variable is set, the project is `demo-*`, or the key's `project_id` differs |

There is deliberately no npm script for production.

## What the numbers mean

- **Viewers** are users whose profile has `isActive === true` and whom the
  server's view decision (`checkDashboardAccess` in
  [dashboardAccess.ts](../../shared/utils/dashboardAccess.ts)) allows. That is
  the check `POST /api/embed/request` makes before it hands out an embed token.
  Each user is decided once per dashboard, so a user reached through several
  grants counts once. The code that let them in (`ADMIN`, `MODERATOR_SCOPE`,
  `DASHBOARD_GRANT`, `FOLDER_GRANT`) is the first rule that matched.
- **The admin listing is never used to count.** `filterAccessibleDashboards`
  lists every dashboard for an admin, including one they are revoked from.
- **Archived dashboards are listed separately**, not dropped. The embed route
  does not read `isArchived` yet (C3, fixed in PR-1a), so an archived dashboard
  still opens for its viewers. Per-user counts and highlights leave archived
  dashboards out.
- **Disabled users and users with no status** are counted apart, as
  *granted but disabled* and *granted, status missing*. The server refuses
  both today. The counts show what reactivating them would restore.
- **Undetermined**: a user with a role that is not admin, moderator or user,
  or a malformed `groups`/`company`, cannot be put through the check. The same
  goes for a dashboard whose fields make the check throw. These cases are
  counted as anomalies, never as allowed or denied.
- **Malformed fields the server still reads** (for example a string where a
  list belongs, which `includes()` matches by substring) are counted as the
  server reads them, and flagged in the anomalies.
- **Folder cycle**: dashboards under a cycle are denied to non-admins with
  `FOLDER_CYCLE` (approved 2026-12-23). They are also reported as bad data.
- **Client vs server** compares today's browser check
  (`FirestoreService.canAccessDashboard`) with the server, for active users and
  non-archived dashboards. The audit does not run the client. It uses
  [clientModel.ts](../../scripts/audit/clientModel.ts), which is built from the
  shared module and pinned to the real client cell by cell in
  [firestoreServiceAccess.test.ts](../../tests/composables/firestoreServiceAccess.test.ts).
  Results are given as client/server: `ALLOW/ALLOW`, `DENY/DENY`, `ALLOW/DENY`
  (the client shows a dashboard the server will refuse), `DENY/ALLOW` (the
  client hides one the server would open) and `HANG` (the client's moderator
  walk would loop on a cycle).
- **Folder integrity**: self-parents, folders on a cycle and folders below
  one, missing parents, depth (a folder whose chain does not reach a root has
  no depth and is counted as undetermined), the height, folder count and
  dashboard count of each root's subtree, dashboards with no folder or with a
  folder that does not exist, and moderator assignments to missing users,
  non-moderators or inactive accounts. No maximum depth is enforced (D7).

## Limits

- **StreamHub policy only.** Anyone holding a link-shared Looker report or
  Google Sheet URL can open it on Google's side, whatever this report says
  ([looker-sharing-policy.md](looker-sharing-policy.md)).
- The report is a snapshot of one read. It is not a log of who opened what.
- It reflects `POST /api/embed/request`. Today the client hides or shows
  dashboards by its own check, and the *Client vs server* section measures
  that difference.
- `folders.isActive` is counted, but it does not change access: the server
  walks inactive folders too.

## Before any production run

1. The owner approves the run (D7), with a date and who runs it.
2. **Cost:** one billed read per document returned, so reads equal the number
   of users, groups, folders and dashboards combined. The last counts
   recorded were 34 dashboards and 13 folders (2026-10-07). With users and
   groups added, that is in the order of a hundred reads, far inside
   Firestore's free quota of 50,000 reads a day. The report prints the exact
   number.
3. Run it from the owner's machine with `.env.local`, never from CI. Keep the
   output in the terminal or in a private note, not in the repo. Add `--ids`
   only if a dashboard has to be found.
4. **Known gap:** the production service account can also write. The audit is
   read-only because of its code, not because of IAM. A read-only identity
   (for example `roles/datastore.viewer`) would close that gap. That is an IAM
   change for the owner to decide, and is not part of this PR.
