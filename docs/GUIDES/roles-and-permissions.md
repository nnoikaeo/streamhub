# 🔐 Roles & Permissions Guide

> **Document Status:** Single Source of Truth for Roles & Access Control
> **Document Owner:** Development Team

**StreamHub Role-Based Access Control (RBAC) with Simplified Permissions (Direct + Company-Scoped)**

---

## 📋 Table of Contents

1. [Overview](#overview)
2. [Role Definitions](#role-definitions)
3. [Moderator Dual-View Model](#moderator-dual-view-model)
4. [Tag Permissions](#tag-permissions)
5. [Permission Structure](#permission-structure)
6. [Folder-level Permissions](#folder-level-permissions)
7. [Access Logic](#access-logic)
8. [Conflict Detection](#conflict-detection)
9. [Effective Access Summary](#effective-access-summary)
10. [Firestore Security Rules](#firestore-security-rules)
11. [Use Cases & Examples](#use-cases--examples)
12. [Implementation Checklist](#implementation-checklist)

---

## 🎯 Overview

**StreamHub** uses **Contextual INTERSECT architecture** for role-based access control:

```text
┌─────────────────────────────────────────┐
│          ROLE HIERARCHY                 │
├─────────────────────────────────────────┤
│                                         │
│              ADMIN                      │
│   ├─ Global access (all companies)      │
│   ├─ No company restrictions            │
│   └─ Manage everything                  │
│                                         │
│           MODERATOR                     │
│   ├─ Company-scoped access              │
│   ├─ Manage assigned folders            │
│   └─ Create/Edit dashboards             │
│                                         │
│              USER                       │
│   ├─ Company-scoped access              │
│   ├─ View-only dashboards               │
│   └─ Based on permissions               │
│                                         │
└─────────────────────────────────────────┘
```

**Key Principle:**
> Access control uses **Contextual INTERSECT**: Role + Company are AND'ed together (security first), while different layers are OR'ed (flexibility).

---

## 👥 Role Definitions

### 1️⃣ USER

**Definition:** Regular employee who can view dashboards based on assigned permissions

**Permissions:**

- ✅ View dashboards (with access rights)
- ✅ View own profile
- ✅ Update own profile (limited)
- ✅ Search and filter dashboards (by tag, by folder)
- ✅ View tags on dashboards (read-only)
- ❌ Create/Edit/Delete dashboards
- ❌ Create/Manage folders
- ❌ Assign/Manage tags
- ❌ Invite users
- ❌ Manage permissions

**Access Scope:**

- **Own Company:** Can view dashboards in their company
- **Other Companies:** Only if explicitly shared
- **Folders:** Can browse assigned folders (read-only)

**Example:**

```text
User: สมชาย (STTH)
├── Company: STTH
├── Role: User
├── Can view:
│   ├── STTH Sales Dashboard (company-scoped)
│   ├── Group Overview (cross-company group)
│   └── Special Report (individual UID)
└── Cannot:
    ├── Edit dashboards
    ├── Create new dashboard
    ├── Invite users
    └── Manage folders
```

**Use Cases:**

- 📱 Sales Representative
- 💰 Accounting Staff
- 👥 Officer
- ⚙️ Engineer

---

### 2️⃣ MODERATOR (Dual-View Model)

**Definition:** Team lead or manager with **2 views**: Viewer mode (like User) and Manager mode (like limited Admin)

**View 1 — Viewer Mode (via "Dashboard" menu):**

- ✅ View dashboards (with access rights) — same as User
- ✅ Search and filter dashboards (by tag, by folder)
- ✅ View tags on dashboards (read-only)
- ❌ Create/Edit/Delete dashboards
- ❌ Assign tags

**View 2 — Manager Mode (via "จัดการ" menu → `/manage/explorer`):**

- ✅ Create/Edit subfolders (in assigned folders)
- ✅ Set subfolder permissions (in assigned folders)
- ✅ Create/Edit/Archive dashboards (in assigned folders)
- ⏸ Delete subfolders or dashboards — [closed for every role](#hard-delete-is-closed)
- ✅ Set dashboard permissions — Layer 1 (Direct) + Layer 2 (Company) for all companies
- ✅ Assign/unassign tags to dashboards (select from existing tags)
- ✅ Move dashboards between assigned folders
- ✅ View activity logs (in company)
- ✅ Access `/manage/explorer` (unified folder + dashboard management)
- ✅ Access `/manage/permissions` (via 🔑 button in explorer — the only way in; without `?dashboard`/`?folder` the page redirects to Explorer)
- ✅ Download who can open a dashboard as CSV (📥 on the permissions page, dashboards in assigned folders only)
- ❌ Set Layer 3 restrictions (Admin only)
- ❌ Create new tags (Admin only)
- ❌ Edit/Delete tags (Admin only)
- ❌ Invite users
- ❌ Manage users (remove, role change)
- ❌ Create company-level folders
- ❌ Access other companies' folders

**Access Scope:**

- **Own Company:** Full management of assigned folders
- **Assigned Folders:** Only folders explicitly assigned
- **Other Companies:** No access
- **Cross-Company:** No cross-company dashboard creation
- **Tags:** Read all tags, assign only in assigned folders

**Example:**

```text
Moderator: นายหา (STTH)
├── Company: STTH
├── Role: Moderator
├── Assigned Folders: ["Operations", "Reports"]
│
├── View 1 (Viewer Mode):
│   ├── ✅ View all accessible dashboards in STTH
│   ├── ✅ Search dashboards
│   ├── ✅ Filter by tags
│   └── ❌ No edit/create/delete actions
│
├── View 2 (Manager Mode):
│   ├── ✅ Create subfolder in Operations
│   ├── ✅ Create dashboard in assigned folders
│   ├── ✅ Edit dashboards in assigned folders
│   ├── ✅ Set permissions for dashboards
│   ├── ✅ Assign tags: [Sales, KPI, Monthly] to dashboards
│   └── ✅ Move dashboard from Operations → Reports
│
└── Cannot:
    ├── Access STTN, STCS folders
    ├── Create top-level folders
    ├── Create/Edit/Delete tags
    ├── Invite new users
    └── Manage other moderators
```

**Use Cases:**

- 🏢 Department Head
- 📊 Data Analyst
- 📈 Report Manager
- 💼 Team Lead

---

### 3️⃣ ADMIN

**Definition:** System administrator with global access across all companies

**Permissions:**

- ✅ View all dashboards (all companies)
- ✅ Create/Edit/Archive dashboards (all companies)
- ✅ Set dashboard permissions (all companies)
- ✅ Download the user list (`/admin/users`, follows the filters) and who can open a dashboard (permissions page) as CSV
- ✅ Create/Edit folders (all companies)
- ⏸ Delete users, dashboards or folders — [closed for every role](#hard-delete-is-closed)
- ✅ Assign folders to moderators
- ✅ Create/Edit/Delete tags (global tag management)
- ✅ Assign tags to any dashboard
- ✅ Invite users (all companies)
- ✅ Edit user profiles (all companies)
- ✅ Change user roles (all companies)
- ✅ Deactivate and reactivate users (all companies)
- ✅ View activity logs (all companies)
- ✅ View system health (`/admin/health`)
- ✅ Configure Looker Studio integrations

**Access Scope:**

- **Global:** All companies, all folders, all dashboards
- **No Restrictions:** Company field doesn't restrict admin access
- **Full Control:** Can manage everything in the system

---

## 🔀 Moderator Dual-View Model

Moderators operate in **2 distinct views**, switching via sidebar navigation:

```text
┌─────────────────────────────────────────────────────────────┐
│                      MODERATOR                              │
│                                                             │
│    ┌─────────────────────┐     ┌─────────────────────────┐ │
│    │  View 1: Viewer     │     │  View 2: Manager        │ │
│    │  (Dashboard menu)   │     │  (จัดการ menu)           │ │
│    │                     │     │                          │ │
│    │  Same as User:      │     │  Limited Admin:          │ │
│    │  - View dashboards  │     │  - CRUD dashboards      │ │
│    │  - Search           │     │  - CRUD subfolders      │ │
│    │  - Filter by tag    │     │  - Assign tags          │ │
│    │  - Read-only        │     │  - Set permissions L1+L2│ │
│    │                     │     │  - Move dashboards      │ │
│    │  No edit/create     │     │  Only in assignedFolders│ │
│    └─────────────────────┘     └─────────────────────────┘ │
│                                                             │
│    Sidebar:                                                 │
│    ▾ แดชบอร์ด          ← View 1 (Viewer)                   │
│      ├ 🏠 หน้าแรก                                           │
│      └ 📊 แดชบอร์ดทั้งหมด                                    │
│    ▾ จัดการ            ← View 2 (Manager)                   │
│      └ 📁 Explorer      (/manage/explorer)                  │
│                                                             │
│    Note: /manage/permissions accessible via 🔑 buttons      │
│    in explorer (on dashboard rows and search results)       │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

**Permission check flow:**

```text
Moderator clicks item
    │
    ▼
Is item in assignedFolders?
    │
   YES → Which view?
    │     │
    │    View 1 (Dashboard) → Read-only (view, search, filter)
    │    View 2 (จัดการ)    → Full CRUD + tag assign + permissions (L1+L2)
    │
   NO → View 1 behavior only (read-only, if has access permission)
```

---

## 🏷️ Tag Permissions

Tags use a separate permission model from dashboards:

### Tag Permission Matrix

| Action | User | Moderator (View 1) | Moderator (View 2) | Admin |
|---|---|---|---|---|
| **View tags on dashboards** | ✅ | ✅ | ✅ | ✅ |
| **Filter by tags** | ✅ | ✅ | ✅ | ✅ |
| **Assign tags to dashboard** | ❌ | ❌ | ✅ (assigned folders) | ✅ (all) |
| **Unassign tags from dashboard** | ❌ | ❌ | ✅ (assigned folders) | ✅ (all) |
| **Create new tags** | ❌ | ❌ | ❌ | ✅ |
| **Edit tags** | ❌ | ❌ | ❌ | ✅ |
| **Delete tags** | ❌ | ❌ | ❌ | ✅ |

### Feature Permissions (Updated)

```typescript
interface FeaturePermissions {
  // Dashboard permissions
  canViewDashboards: boolean
  canCreateDashboard: boolean
  canEditDashboard: boolean
  canDeleteDashboard: boolean
  canShareDashboard: boolean // ⚠️ ไม่มี UI ไหนอ่านแล้ว ตั้งแต่ลบ Quick Share (2026-08-18)

  // Folder permissions
  canCreateFolder: boolean // ⚠️ ไม่มี UI ไหนอ่านแล้ว ตั้งแต่ลบ stub สร้างโฟลเดอร์ (2026-08-19) — Explorer ใช้ `canCreateInCurrentFolder` ของตัวเอง
  canEditFolder: boolean
  canDeleteFolder: boolean

  // Tag permissions (NEW)
  canManageTags: boolean        // Create/Edit/Delete tags (Admin only)
  canAssignTags: boolean        // Assign/unassign tags to dashboards

  // Admin permissions
  canAccessAdmin: boolean
  canManageUsers: boolean
}
```

### Role → Permission Mapping (Updated)

```typescript
const ROLE_PERMISSIONS = {
  admin: {
    canViewDashboards: true,
    canCreateDashboard: true,
    canEditDashboard: true,
    canDeleteDashboard: false,   // Hard delete is closed
    canShareDashboard: true,
    canCreateFolder: true,
    canEditFolder: true,
    canDeleteFolder: false,      // Hard delete is closed
    canManageTags: true,         // ✅ Admin only
    canAssignTags: true,         // ✅
    canAccessAdmin: true,
    canManageUsers: true,
  },
  moderator: {
    canViewDashboards: true,
    canCreateDashboard: true,    // In assigned folders only
    canEditDashboard: true,      // In assigned folders only
    canDeleteDashboard: false,   // Hard delete is closed
    canShareDashboard: true,
    canCreateFolder: true,       // Subfolders in assigned folders
    canEditFolder: true,         // In assigned folders only
    canDeleteFolder: false,      // Hard delete is closed
    canManageTags: false,        // ❌ Cannot create/edit/delete tags
    canAssignTags: true,         // ✅ In assigned folders only
    canAccessAdmin: false,
    canManageUsers: false,
  },
  user: {
    canViewDashboards: true,
    canCreateDashboard: false,
    canEditDashboard: false,
    canDeleteDashboard: false,
    canShareDashboard: false,
    canCreateFolder: false,
    canEditFolder: false,
    canDeleteFolder: false,
    canManageTags: false,        // ❌
    canAssignTags: false,        // ❌
    canAccessAdmin: false,
    canManageUsers: false,
  }
}
```

> ⚠️ **Feature permissions are derived from the role and nothing else.** `initializePermissions` copies `ROLE_PERMISSIONS[user.role]` field by field ([app/stores/permissions.ts](../../app/stores/permissions.ts)); there is no per-user override, in the store or in Firestore. So "an admin with one capability removed" is not a state this system can be put into — change the role, or change the matrix for every holder of that role.
>
> Two consequences worth knowing before you read a page guard:
>
> - A guard that re-checks a capability the route's middleware already implies is defense-in-depth with no reachable path. `/admin/tags` checks `canManageTags`, but the `admin` middleware has already turned away anyone without `canAccessAdmin`, and every role that clears that check has `canManageTags: true`. Keep the guard — it is what makes the matrix safe to edit — but do not expect to be able to trigger it.
> - The matching test case (TC 3.8.7) is recorded ⊘ N/A for exactly this reason. If per-user overrides are ever built, that case becomes runnable again and should go back to ☐.

---

## 🔐 Permission Structure

**This section is the SINGLE SOURCE OF TRUTH for permissions.**

---

### Dashboard / Folder Access Structure (v6.1 — Looker-style visibility)

Dashboards and folders use a **default-private** model with an explicit public flag (DESIGN-001, 2026-07):

```typescript
// Layer 1: Direct Access
interface DirectAccess {
  users: string[]   // User UIDs (direct grant)
  groups: string[]  // Group IDs (cross-company groups OK)
}

// Layer 2: Company-Scoped Access
// Selecting a company = ALL users in that company get access
type CompanyAccess = string[]  // Company IDs e.g. ["STTH", "STTN"]

// Combined
interface AccessControl {
  public?: boolean         // Explicit org-wide public (default false = PRIVATE)
  direct: DirectAccess
  company: CompanyAccess
}

// Layer 3: Restrictions (Explicit Deny)
interface AccessRestrictions {
  revoke: string[]   // UIDs explicitly denied
  expiry: { [userId: string]: Date }  // Time-limited access
}
```

`checkDashboardAccess` in [shared/utils/dashboardAccess.ts](../../shared/utils/dashboardAccess.ts) is the only server-side entry point to access control (moved from `server/utils/companyAccess.ts` in P0-1 PR-0b, so the client can use the same module in PR-3b). It takes named shapes — `AccessDashboard`, `AccessFolder`, `AccessUser` — rather than `Dashboard` / `Folder` / `User`, because handlers pass raw store records whose timestamps are ISO strings or Firestore `Timestamp`s, not the `Date` those types declare.

Every decision carries a typed `code` (`ADMIN`, `MODERATOR_SCOPE`, `DASHBOARD_GRANT`, `FOLDER_GRANT`, `REVOKED`, `EXPIRED`, `FOLDER_RESTRICTED`, `NO_GRANT`, `FOLDER_CYCLE`, …). Branch on `code` or `allowed`, never on `reason` — `reason` is display text (amendment A7). `decideDashboardAction` decides `view`, `source`, `manage`, `permissions` and `delete` separately; only `view` has callers so far. The shared fixture [accessMatrix.ts](../../tests/fixtures/accessMatrix.ts) pins every dashboard × principal cell, with the server's and the client's expected answer kept apart.

**Server access evaluation (`checkDashboardAccess`):**

```text
user.role === 'admin'                → ALLOW, unless named in the dashboard's revoke list
folder chain loops (bad data)        → DENY FOLDER_CYCLE (the walk used to hang)
dashboard revoke / expiry            → DENY
inheriting ancestor revoke / expiry  → DENY
moderator assigned to the folder or any ancestor → ALLOW
dashboard grant: public, user, group, company   → ALLOW
inheriting ancestor's grant (same four)         → ALLOW
otherwise                            → DENY   (default private)
```

A missing parent folder ends the walk: what was found below it still counts.

**The client check (`useFirestoreService.checkAccess`) is not the same** — it is unchanged until PR-3b, and the fixture records where it differs (Technical Design v2, C2): it reads no folder inheritance and no folder restrictions, it lets an admin past a revoke, and its moderator walk has no cycle guard. Its evaluation:

> Third check retired in PR #372. `useMockData.ts` held one, reached only through `MockDashboardService`, which no branch of `useServiceMode` could select (PR #371). It still carried the pre-DESIGN-001 rule — `access.company.length === 0` meaning "everyone" — so it would have re-opened every private dashboard had anything ever called it. The JSON mock path has no check of its own: it goes through `/api/mock/*`, which uses the shared `checkDashboardAccess` like the rest of the server.

```text
user.role === 'admin'                → ALLOW (bypass — a revoke is not read)
dashboard revoke / expiry            → DENY
moderator manages the folder (or an ancestor via assignedModerators) → ALLOW
access.public === true               → ALLOW (every logged-in user)
user.uid in direct.users             → ALLOW
any user.groups[] in direct.groups   → ALLOW  (group membership read from user.groups[], NOT group.members[])
user.company in company[]            → ALLOW
otherwise                            → DENY   (default private — folder grants are never read)
```

> ⚠️ **`expiry` is not a plain `Date` on the wire.** Firestore stores it as a `Timestamp`, the JSON store as an ISO string, and the type declares `Date`. Compare it through `isExpired` (`shared/utils/dates.ts`), never `new Date(value)` — on a `Timestamp` that yields `Invalid Date`, compares `false`, and grants access to someone whose window has closed. This shipped as a live defect until PR #364.

> ⚠️ **An empty `company: []` no longer means "all companies".** Before DESIGN-001 it did; now a dashboard with no public flag, no grants, and no company is **private** (admin + inheriting folders + managing moderators only). To make something org-wide public, set `access.public = true` (🌐 toggle in the permission editor).

> Group grants resolve via each user's `user.groups[]` field (the field access control reads). `group.members[]` is a denormalized mirror kept in sync on save (`app/utils/groupSync.ts`, BUG-005).

> Deleting a group asks first — "มีสมาชิก N คน" — then strips the id from every member's `groups[]` (`app/utils/cascadeDelete.ts`, BUG-005). Deleting a user used to strip their uid from `group.members[]` and `folders.assignedModerators[]` the same way; PR-A2 removed that half together with user delete. Before this, a deleted group kept rendering as a badge on the admin users table, and a deleted moderator stayed assigned to their folders — `npm run audit:orphans` found five such folders on production, cleaned with `scripts/clean-orphan-refs.mjs` on 2026-08-20.

> **History — paused by PR-A2.** The user side of that cascade was run end to end on production on 2026-08-20 (TC 3.2.11). Since accounts only exist by accepting an invitation, the disposable one has to be written directly: `node scripts/qa-cascade-user.mjs seed --apply` creates a `uid_qa_` user named from both a `group.members[]` and a `folder.assignedModerators[]`, and `restore --apply` removes it again. Deleting it through `/admin/users` produced the expected dialog ("ถูกอ้างอิงอยู่ใน 1 กลุ่ม และ 1 โฟลเดอร์ที่ดูแล") and left `audit:orphans` at 0. Note that the cleanup writes `assignedModerators: []` rather than removing the field, which is why restore uses `FieldValue.delete()`.

**Permission Metadata** (provenance tracking):

```typescript
interface PermissionMetadata {
  setBy: string      // UID of the user who set the permission
  setByName?: string // Display name (denormalized)
  setAt: string      // ISO date string
}
```

**Folder-level Permissions** (v6.0):

```typescript
interface Folder {
  // ... existing fields ...
  access?: AccessControl           // Optional folder-level permissions
  restrictions?: AccessRestrictions
  inheritPermissions?: boolean     // Default false — when true, cascades to all dashboards
  permissionMeta?: PermissionMetadata
}
```

**Changes from v5.0:**

- `direct.roles[]` removed — roles no longer used in direct access
- `company` changed from `{ [companyId]: { roles, groups } }` → `string[]`
- Selecting a company grants access to ALL users in that company (no group/role filter)
- New: `permissionMeta` for provenance tracking
- New: `Folder.inheritPermissions` for folder-level cascade

**Changes in v6.1 (DESIGN-001, 2026-07):**

- New: `access.public?: boolean` — explicit org-wide public flag (default false)
- **Default is now PRIVATE.** Empty `company: []` is no longer treated as "all companies"; per-user/group grants now actually restrict access
- New: moderators can access dashboards in folders they manage (`assignedModerators`), matching their Explorer scope
- Permission editor gained a 🌐 public toggle + a visibility banner (สาธารณะ / จำกัดสิทธิ์). Discover badges show 🌐 สาธารณะ or 🔒 จำกัดสิทธิ์ instead of "ทุกบริษัท"

---

## 📁 Folder-level Permissions

Folders can optionally have their own permissions that cascade down to all dashboards inside.

### How It Works

- `inheritPermissions: boolean` (default `false`) — opt-in flag on each folder
- When `true`, the folder's `access` and `restrictions` are OR-merged with each dashboard's own permissions
- Ancestor chain is walked upward (child → parent → grandparent → root)

### OR-merge Rule

```text
Final access = (DashboardPerms OR FolderPerms_ancestor1 OR FolderPerms_ancestor2 ...)
               AND NOT (DashboardRestrictions OR FolderRestrictions_ancestor1 ...)
```

Only ancestor folders with `inheritPermissions === true` are included.

### Permission Metadata (Provenance)

When permissions are saved on a folder or dashboard, `permissionMeta` records who set them:

```typescript
interface PermissionMetadata {
  setBy: string      // UID of the user who saved
  setByName?: string // Display name (denormalized)
  setAt: string      // ISO date string
}
```

This is displayed in the inherited permissions section as provenance info.

### Example

```text
Root Folder (no permissions)
 └── Finance (inheritPermissions: true, company: ["STTH"])
      ├── Budget Dashboard ← inherits STTH access from Finance folder
      └── Revenue Dashboard (direct users: ["uid-1"]) ← has own + inherited
```

---

### Groups Collection (Reusable)

Groups are shared across dashboards:

```firestore
/groups/{groupId}
  ├── name: string             // "Finance Team"
  ├── description: string
  ├── members: array           // Array of UIDs
  │   ├── "uid:uid-1"
  │   ├── "uid:uid-2"
  │   └── "uid:uid-3"
  ├── createdBy: string
  ├── createdAt: timestamp
  └── metadata: { ... }

// Benefits:
// - 1 UID can be in multiple groups
// - 1 group can be in multiple dashboards
// - Central member management
// - Automatic access when added to group
```

---

## ⚙️ Access Logic

### Access Logic (v6.0 — Simplified)

**Layer 1: Direct Access (OR)**

```text
User CAN ACCESS if:
  userId in access.direct.users
  OR any of user.groups in access.direct.groups

(No company filter for direct access)
```

**Layer 2: Company-Scoped (simplified)**

```text
User CAN ACCESS if:
  user.company in access.company

(Any user from a listed company gets access — no role/group filter needed)
```

**Layer 3: Restrictions (Explicit Deny)**

```text
User CANNOT ACCESS if:
  userId in restrictions.revoke
  OR (userId in restrictions.expiry AND expiry < now())
```

**Final Access Decision:**

```javascript
allow read: if
  // Layer 1: Direct (OR)
  access.direct.users.includes(userId)
  OR user.groups.some(g => access.direct.groups.includes(g))

  // Layer 2: Company-Scoped
  OR access.company.includes(user.company)

  // Layer 3: Restrictions (AND NOT)
  AND !restrictions.revoke.includes(userId)
  AND !isExpired(userId, restrictions.expiry)
```

**Folder Inheritance:**

```javascript
// For each ancestor folder with inheritPermissions === true:
folderGrant = folderAccess.company.includes(user.company)
           || folderAccess.direct.users.includes(userId)
           || user.groups.some(g => folderAccess.direct.groups.includes(g))

// Final
finalAccess = (dashboardGrant OR folderGrant)
           AND NOT (dashboardRevoke OR folderRevoke)
```

---

## ⚠️ Conflict Detection

The permission editor detects 3 types of conflicts and shows inline warnings:

### 1. Redundant Grant (`redundant-grant`)

A user has direct access but is already covered by a company or group rule.

**Example:** User "สมชาย" added individually, but company "STTH" is already granted → Redundant.

**Severity:** ℹ️ Info — not a problem, but wasteful.

### 2. Revoke vs Inherited Grant (`revoke-vs-inherited-grant`)

A user is revoked at the current level, but still has inherited access from a parent folder.

**Example:** User "สมชาย" revoked here, but folder "Finance" (ancestor) grants access.

**Severity:** ⚠️ Warning — revoke is applied at this level but inherited access may override.

### 3. Grant vs Inherited Revoke (`grant-vs-inherited-revoke`)

A user is granted access here, but revoked in an ancestor folder.

**Example:** User "สมชาย" granted access here, but revoked in folder "Finance" (ancestor).

**Severity:** ⚠️ Warning — OR-merge grants access, but inherited revoke blocks it.

---

## Hard delete is closed

Since PR-A2, no app user of any role can delete a **user**, a **dashboard** or a **folder**, empty folders
included. The pages have no delete button, and `firestore.rules` says `allow delete: if false` for the three
collections. It is temporary.

| Instead of deleting | Do this |
| --- | --- |
| A user | Switch the account off on `/admin/users` |
| A dashboard | Archive it from its own page |
| A folder | Leave it. Empty folders stay for now |

- **A folder's `isActive` is not a replacement for delete.** It does not control access, so `/admin/folders` shows
  it read-only and has no switch.
- Archive hides a dashboard from lists, and since PR-1a only an active admin can open its report through StreamHub.
  Everyone else gets a message, even with a grant. Three things it does not do: close a report that is already open
  on someone's screen, block the Looker or Google Sheets URL itself, or stop a moderator in scope from undoing the
  archive in the dashboard form.
- Groups, tags, companies and regions can still be deleted by an admin.
- The Firebase Console and the Admin SDK are outside the client rules, so whoever holds those rights can still delete.
- Admins and moderators can still overwrite dashboard and folder documents from the client until R1.

---

## 📊 Effective Access Summary

The permissions page shows an expandable summary of the actual users who have access after all rules are resolved.

### How It Works

1. Collect all users from:
   - Direct users
   - Group members (expanded)
   - Company users (all users in selected companies)
   - Inherited folder permissions (recursively)
2. Deduplicate by UID
3. Remove restricted users (revoked + expired)
4. Display: **"ผลลัพธ์รวม: N คน มีสิทธิ์เข้าถึง"**
5. Expand to see each user with their source (e.g., "สิทธิ์ตรง", "กลุ่ม Finance", "บริษัท STTH", "📁 Finance")

---

## 🛡️ Firestore Security Rules

> **Note:** These rules will be updated when moving from mock data to real Firestore.
> The current implementation uses mock JSON APIs with server-side access checks.

### Dashboard Rules (v6.0 Simplified)

```javascript
match /dashboards/{dashboardId} {
  let access = resource.data.access;
  let restrictions = resource.data.restrictions;
  let userCompany = request.auth.token.company;
  let userGroups = request.auth.token.groups;  // Array

  // =========================================
  // Read Access (v6.0 Simplified)
  // =========================================
  allow read: if
    // Layer 1: Direct access
    request.auth.uid in access.direct.users
    OR userGroups.hasAny(access.direct.groups)

    // Layer 2: Company-scoped (simplified — whole company)
    OR userCompany in access.company

    // Layer 3: Check restrictions
    AND !(request.auth.uid in restrictions.revoke)
    AND !isExpired(request.auth.uid, restrictions.expiry);

  // =========================================
  // Write Access (Edit)
  // =========================================
  allow write: if
    request.auth.token.role == "admin"
    OR request.auth.uid == resource.data.owner;

  // =========================================
  // Delete Access
  // =========================================
  allow delete: if
    request.auth.token.role == "admin"
    OR request.auth.uid == resource.data.owner;
}

// =========================================
// Helper Functions
// =========================================

function isExpired(uid, expiryMap) {
  let expiry = expiryMap[uid];
  return expiry != null && expiry < request.time;
}
```

---

## 💡 Use Cases & Examples

### Example 1: Company-Specific Dashboard (v6.0)

```text
Dashboard: "STTH Daily Report"
access: {
  direct: { users: [], groups: [] },
  company: ["STTH"]
}
restrictions: { revoke: [], expiry: {} }

Access Results:
✅ somchai (STTH) → Can view (company match)
✅ nayha (STTH) → Can view (company match)
❌ user1 (STTN) → Cannot view (company mismatch)
✅ admin → Can view (admin override)
```

### Example 2: Group-Based Access (v6.0)

```text
Dashboard: "Finance Report"
access: {
  direct: { users: [], groups: ["finance-team"] },
  company: []
}

Group "finance-team": members = ["uid-1", "uid-2", "uid-3"]

Access Results:
✅ uid-1 (groups=[finance-team]) → Can view (group match)
✅ uid-2 (groups=[finance-team]) → Can view (group match)
❌ uid-4 (groups=[sales]) → Cannot view (no match)
```

### Example 3: Cross-Company Group (v6.0)

```text
Dashboard: "Global Metrics"
access: {
  direct: { users: [], groups: ["executives"] },
  company: []
}

Group "executives": members = ["ceo-stth", "cfo-sttn", "director-stcs"]

Access Results:
✅ ceo-stth (STTH, groups=[executives]) → Can view
✅ cfo-sttn (STTN, groups=[executives]) → Can view
✅ director-stcs (STCS, groups=[executives]) → Can view
(Cross-company OK — groups are not company-scoped)
```

### Example 4: Individual + Expiry (v6.0)

```text
Dashboard: "Q1 Audit"
access: {
  direct: { users: ["uid-auditor"], groups: [] },
  company: []
}
restrictions: {
  revoke: [],
  expiry: { "uid-auditor": "2024-02-28T23:59:59Z" }
}

Access Results:
✅ uid-auditor (before 2024-02-28) → Can view
❌ uid-auditor (after 2024-02-28) → Cannot view (expired)
```

### Example 5: Folder Inheritance (v6.0)

```text
Folder: "Finance" (inheritPermissions: true)
access: {
  direct: { users: [], groups: [] },
  company: ["STTH"]
}
permissionMeta: { setBy: "admin-1", setByName: "Admin", setAt: "2026-03-18" }

  └── Dashboard: "Budget Report" (no direct permissions)
      access: { direct: { users: ["uid-1"], groups: [] }, company: [] }

Effective access for "Budget Report":
✅ uid-1 → via direct user grant
✅ any STTH user → via inherited folder permission
```

---

## ✅ Implementation Checklist

### Phase 1: Database Schema ✅ COMPLETED

- [x] Add `access.direct` to dashboards — `DirectAccess` interface in `types/dashboard.ts`
- [x] Add `access.company` to dashboards — `CompanyAccess = string[]` in `types/dashboard.ts`
- [x] Add `restrictions` to dashboards — `AccessRestrictions` interface in `types/dashboard.ts`
- [x] Create `groups` collection — `.data/groups.json` + `server/api/mock/groups.*`
- [x] Add `groups` array to users — in mock users data
- [x] Create `tags` collection — `.data/tags.json` + `server/api/mock/tags/`
- [x] Add `tags: string[]` to dashboards — in `Dashboard` type (`types/dashboard.ts`)

### Phase 2: Firestore Rules ⏳ PENDING (Real Firebase)
>
> Current implementation uses mock JSON API (`server/api/mock/`). Rules below apply when migrating to real Firestore.

- [ ] Implement Layer 1 rules (direct)
- [ ] Implement Layer 2 rules (company-scoped — simplified string[])
- [ ] Implement Layer 3 rules (restrictions)
- [ ] Implement tag collection rules (read: all auth, write: admin only)
- [ ] Test all scenarios

### Phase 3: Pinia Stores ✅ COMPLETED

- [x] Create `stores/permissions.ts` — role-based permissions with `can()`, `hasAll()`, `hasAny()`
- [x] Add `canManageTags` and `canAssignTags` to permissions — defined per role in permissions store
- [x] Create `stores/tags.ts` — tag CRUD + `selectedTagIds` + filter toggle
- [x] Implement permission checking functions — `initializePermissions(user)` in permissions store
- [x] Load user groups on login — handled in `useAuth.ts`

### Phase 4: UI Components ✅ COMPLETED

- [x] Create permission guard components — permissions store used directly in components
- [x] Update dashboard list filtering — `TagFilter.vue` component implemented
- [x] Add permission indicators — role-based UI gating via permissions store
- [x] Create TagBadge, TagSelector, TagFilter, TagManager components — all in `components/dashboard/`; TagManager via `/admin/tags` page + `TagForm.vue`
- [x] Restructure sidebar navigation — `UnifiedSidebar.vue` + `useRoleNavigation.ts` composable
- [x] Implement Moderator dual-view switching — `useModeratorFolders` + `useModeratorDashboards` + `/manage/explorer`
- [x] Refactor PermissionEditor to unified 3-column layout (v6.0 — no tabs)
- [x] Create `/manage/permissions` page (moderator permission editor)
- [x] Create `/manage/explorer` page (unified folder + dashboard management)
- [x] Create `/admin/explorer` page (admin file explorer with moderator assignment)
- [x] Create shared ExplorerPage + PermissionsPage components
- [x] Update moderator sidebar navigation → Explorer menu
- [x] Add 🔑 shortcut buttons in explorer → permissions page

### Phase 5: Permission System v6.0 (Completed)

- [x] Part 1: Types (AccessControl simplified, PermissionMetadata), Mock Data
- [x] Part 2: Permission Algorithm (simplified company check, folder-aware)
- [x] Part 3: PermissionEditor.vue — Unified 3-Column (no tabs)
- [x] Part 4: PermissionsPage.vue — Inherited permissions, conflict detection, effective access, folder/dashboard mode toggle, provenance *(the mode toggle and in-page picker were removed 2026-09-28, #494 — the page is opened only from 🔑 in Explorer)*
- [x] Part 5: Services (saveFolderPermissions, getFolderPermissions, resolveEffectiveUsers)
- [x] Part 6: Cleanup + Documentation update

---

## 📚 Related Documents

- [Database Schema](./database-schema.md) - For field definitions, **see Permission Structure section above**
- [Company Management](./company-management.md) - For company setup, **see Use Cases section above**
- [User Flows](../DESIGN/user-flows.md) - For access flow diagrams
