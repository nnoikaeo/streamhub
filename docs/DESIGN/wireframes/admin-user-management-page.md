# Admin User Management Page

> **Purpose:** Manage users across all companies (Edit, Toggle Active, Filter)
> **Users:** Admin role only
> **Current Implementation:** `app/pages/admin/users/index.vue`

---

## Key Principle

**User Management = Search, Filter, Edit, Toggle Active**

- View all users with company/role/group/status filters
- Download the filtered list as CSV (ชื่อ นามสกุล บริษัท กลุ่ม gmail สถานะ) — for comparing with One Data's PIC sheet (#518; columns reordered 2026-11)
- Edit user info: name, company, role, groups, moderator folders
- New users are invited via `/admin/invitations` only (no direct create here)
- Every user record is backed by a real Firebase Auth UID

---

## Page Layout

```text
┌──────────────────────────────────────────────────────────────┐
│  จัดการผู้ใช้                          [📥 ดาวน์โหลดรายชื่อ] │
├──────────────────────────────────────────────────────────────┤
│  [ค้นหาตามอีเมล หรือ ชื่อ...] [บทบาท▼] [บริษัท▼] [กลุ่ม▼]   │
│  [สถานะ▼] [🔄 ล้างตัวกรอง]                                   │
├──────────────────────────────────────────────────────────────┤
│  ชื่อ            บทบาท    บริษัท   กลุ่ม     สถานะ  จัดการ  │
│  IT Streamwash   admin    STTH     -         ●      ✏️      │
│  Survey Streams  user     OAYT     operations ●     ✏️      │
│  Nattha Mod.     moderator STTH    finance    ●     ✏️      │
│  Nopphol Noi.    moderator INFE    sales      ●     ✏️      │
├──────────────────────────────────────────────────────────────┤
│  แสดง 1–7 จาก 7 รายการ          [← ก่อนหน้า] [1] [ถัดไป →] │
└──────────────────────────────────────────────────────────────┘
```

**ปิดการลบชั่วคราว (PR-A2):** ไม่มีปุ่มลบ และมีข้อความใต้หัวหน้าให้ปิดสถานะบัญชีแทน ([รายละเอียด](../../GUIDES/roles-and-permissions.md#hard-delete-is-closed))

**Note:** ไม่มีปุ่ม "เพิ่มผู้ใช้ใหม่" — การสร้าง user ใหม่ใช้ `/admin/invitations`

**📥 ดาวน์โหลดรายชื่อ** — ได้เฉพาะแถวที่เหลือตามตัวกรอง ชื่อไฟล์ติดบริษัท/กลุ่มที่กรอง (`streamhub-users-<บริษัท>-<กลุ่ม>-<วันที่>.csv`) · ไม่มีแถวเหลือ ⇒ ปุ่มเทา · ตัวกรองกลุ่มอ่านจาก `users.groups[]` ฝั่งที่ระบบตรวจสิทธิ์ใช้ (BUG-005)

---

## Edit User Modal (v3.0 — field order agreed with One Data 2026-11)

```text
┌──────────────────────────────────────────────────┐
│  แก้ไขผู้ใช้                                  ✕ │
├──────────────────────────────────────────────────┤
│                                                    │
│  ชื่อ                     นามสกุล                │
│  ┌─────────────────────┐  ┌─────────────────────┐ │
│  │ สมชาย               │  │ ใจดี                │ │ ← optional, both
│  └─────────────────────┘  └─────────────────────┘ │
│                                                    │
│  บริษัท                                          │
│  ┌────────────────────────────────────────────┐  │
│  │ STSB (Hub) - บริษัท สตรีมวอช (กรุงเทพใต้) ▼│  │
│  └────────────────────────────────────────────┘  │
│                                                    │
│  กลุ่ม                     (hidden for admin)    │
│  ┌────────────────────────────────────────────┐  │
│  │ [Technician ✕]  + เพิ่มกลุ่ม ▼            │  │
│  └────────────────────────────────────────────┘  │
│                                                    │
│  Gmail *                                         │
│  ┌────────────────────────────────────────────┐  │
│  │ 🔒 somchai.j@gmail.com                     │  │ ← disabled (read-only)
│  └────────────────────────────────────────────┘  │
│                                                    │
│  บทบาท                                           │
│  ┌────────────────────────────────────────────┐  │
│  │ Moderator                               ▼  │  │
│  └────────────────────────────────────────────┘  │
│                                                    │
│  ╔══ แสดงเฉพาะเมื่อ บทบาท = Moderator ══════╗  │
│  ║  โฟลเดอร์ที่จัดการได้                      ║  │
│  ║  ☑ Sales Reports  ☐ Finance Reports  …     ║  │
│  ╚═════════════════════════════════════════════╝  │
│                                                    │
│                      [ ยกเลิก ]  [ บันทึก ]      │
└──────────────────────────────────────────────────┘
```

### Field Behavior

| Field | Edit | Notes |
|-------|------|-------|
| ชื่อ / นามสกุล | editable, optional | Spelled as in the PIC's ชื่อ-สกุล column. Both blank ⇒ the table shows `—` and dialogs show the email (`userLabel`) |
| บริษัท | editable | Grouped by region |
| กลุ่ม | editable | Multi-select from AdminGroup list; hidden for admin, cleared on save |
| Gmail | disabled (read-only) | Set by Firebase Auth, cannot change |
| บทบาท | editable | admin / moderator / user |
| โฟลเดอร์ที่จัดการได้ | editable | แสดงเฉพาะเมื่อ role = moderator |

The single "ชื่อจริง *" field (v2.0) is gone: users no longer store `name` (see [database-schema.md](../../GUIDES/database-schema.md#4-users-collection)).

---

## Save Mechanism (Approved 2026-04-16)

เมื่อกด "บันทึก" จะมี write operations แยกกัน 2 ส่วน:

### Part 1 — Update User document

```text
users/{uid}  ← updateDoc
  name, company, role, groups
```

### Part 2 — Update Folder documents (moderator only)

```text
folders/{folderId}  ← updateDoc (for each changed folder)
  assignedModerators: [...] (add/remove uid)
```

**Scenarios:**

- Role เปลี่ยนจาก `moderator` → `user`/`admin`: ลบ uid ออกจาก `assignedModerators` ของทุก folder ที่เคย assign
- Role ยังคงเป็น `moderator`: diff folder checkboxes → เพิ่ม/ลบ uid เฉพาะ folder ที่เปลี่ยน
- Role ไม่ใช่ `moderator`: ไม่มี folder write

---

## Folder Picker UI Spec

- **แสดง:** เฉพาะ folder ที่ `isActive = true`
- **Layout:** Tree hierarchy โดยแสดง indentation ตาม `parentId`
- **Pre-select:** โหลด folders ที่มี `assignedModerators` contains `user.uid` อยู่แล้ว
- **Checkbox behavior:** parent checkbox เป็น independent (ไม่ cascade ไป children)

---

## Groups UI Spec

- **Data source:** `useAdminGroups` — fetch รายชื่อ `AdminGroup` ทั้งหมด
- **Store:** `User.groups: string[]` เก็บ **ID** ของ group — เช่น `["sales", "finance"]` (ตรงกับ `AdminGroup.id` และ `dashboard.access.direct.groups[]`)
- **UI:** multi-select — value = `group.id`, label = `group.name` (แสดงชื่อที่อ่านง่าย)
- **Filter:** แสดงเฉพาะ group ที่ `isActive = true`

---

## Related Documents

| Document | Link |
|----------|------|
| Implementation Plan | [edit-user-form-plan.md](../../OPERATIONS/archive/edit-user-form-plan.md) |
| Roles & Permissions Guide | [roles-and-permissions.md](../../GUIDES/roles-and-permissions.md) |
| Permission Management Wireframe | [admin-permission-management-page.md](./admin-permission-management-page.md) |

---

**Created:** 2026-02-14
**Updated:** 2026-04-16
