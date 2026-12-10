<script setup lang="ts">
import PageLayout from '~/components/compositions/PageLayout.vue'
import UserForm from '~/components/admin/forms/UserForm.vue'
import { useAdminBreadcrumbs } from '~/composables/useAdminBreadcrumbs'
/**
 * Admin Users Management Page
 *
 * Features:
 * - Display all users in DataTable
 * - Edit, Delete, Toggle Active operations
 * - Filter by role, company, group, active status
 * - Download the filtered list as CSV (ชื่อ นามสกุล บริษัท กลุ่ม gmail สถานะ) to compare with the One Data PIC sheet
 * - Search by email or name
 * - Protected by admin middleware
 *
 * Note: Creating new users is handled exclusively via /admin/invitations
 * to ensure every user account is backed by a real Firebase Auth UID.
 *
 * Route: /admin/users
 * Middleware: auth, admin
 *
 * WORKFLOW:
 * 1. Page loads → auth & admin middleware checks
 * 2. onMounted → fetchUsers() loads all users from useAdminUsers composable
 * 3. DataTable renders users with columns (email, name, role, company, groups, isActive)
 * 4. User actions:
 *    - Click "แก้ไข" → handleEditUser → showUserModal with selectedUser
 *    - Click "ลบ" → handleDeleteUser → showConfirmDialog with userToDelete
 *    - Click toggle → handleToggleActive → showToggleDialog with userToToggle
 * 5. FormModal with UserForm → userFormRef.submit() → validates → handleSaveUser
 * 6. ConfirmDialog → confirmDeleteUser / confirmToggleActive
 * 7. Filters: search, role, company, group, active status → filteredUsers computed property
 *
 * COMPONENTS USED:
 * - DataTable: Generic table component (auto-imported from ~/components/admin)
 * - FormModal: Modal wrapper for user form (auto-imported from ~/components/admin)
 * - UserForm: Form component for editing user data (explicitly imported - nested in ~/components/admin/forms/)
 * - ConfirmDialog: Confirmation dialog for delete/toggle actions (auto-imported from ~/components/admin)
 *
 * COMPOSABLES USED:
 * - useAdminUsers: Fetch, update, delete users
 * - useAdminCompanies: Fetch companies for filter dropdown
 * - useAdminFolders: Fetch folders for breadcrumb
 * - useAdminBreadcrumbs: Generate breadcrumb navigation
 */

import { ref, computed, onMounted, watch } from 'vue'
import type { User } from '~/types/dashboard'
import type { UserFormSubmitPayload } from '~/components/admin/forms/UserForm.vue'
import { useAdminUsers } from '~/composables/useAdminUsers'
import { useAdminCompanies } from '~/composables/useAdminCompanies'
import { useAdminRegions } from '~/composables/useAdminRegions'
import { useAdminFolders } from '~/composables/useAdminFolders'
import { useAdminGroups } from '~/composables/useAdminGroups'
import { planUserDeleteCascade, applyUserDeleteCascade } from '~/utils/cascadeDelete'
import { useAdminCrudPage } from '~/composables/useAdminCrudPage'
import {
  diffFolderAssignments,
  applyFolderAssignments,
} from '~/utils/folderAssignment'
import { diffIds, applyUserGroupsSync } from '~/utils/groupSync'
import { userGroupChips } from '~/utils/groupDisplay'
import { usersCsv, allDashboardsAccessCsv } from '~/utils/accessExport'
import { useAdminDashboards } from '~/composables/useAdminDashboards'
import { downloadCsv, csvDateStamp, fileNamePart } from '~/utils/csv'

const { breadcrumbs } = useAdminBreadcrumbs()

// Page meta
definePageMeta({
  middleware: ['auth', 'admin'],
  layout: 'default',
})

console.log('📄 [admin/users/index.vue] Users management page initialized')

// States
const { users, loading, fetchUsers, updateUser, deleteUser, setUserActive } = useAdminUsers()
const { companies, fetchCompanies } = useAdminCompanies()
const { regions, fetchRegions } = useAdminRegions()
const { folders, fetchFolders, updateFolder, buildFolderTree } = useAdminFolders()
const { groups, fetchGroups, updateGroup } = useAdminGroups()
const { dashboards, fetchDashboards } = useAdminDashboards()

// CRUD page state (modal, dialog, handlers) — edit + delete + toggle only
// Note: handleSave from useAdminCrudPage is replaced by a custom handler below
// because UserForm now emits a structured payload (user + folder assignments).
const {
  showFormModal: showUserModal,
  showConfirmDialog,
  showToggleDialog,
  selectedItem: selectedUser,
  itemToDelete: userToDelete,
  itemToToggle: userToToggle,
  formRef: userFormRef,
  handleEdit: handleEditUser,
  handleDelete: handleDeleteUser,
  handleToggleActive,
  confirmDelete: confirmDeleteUser,
} = useAdminCrudPage<User>({
  idKey: 'uid',
  displayKey: 'email',
  createFn: async () => undefined,
  updateFn: updateUser,
  deleteFn: deleteUser,
  resourceLabel: 'ผู้ใช้',
  // Deleting the account leaves the uid in group.members[] and in the folders
  // they moderated otherwise — nothing else ever removes it. [BUG-005]
  onDeleted: async (user) => {
    const cascade = planUserDeleteCascade(user.uid, groups.value, folders.value)
    const writes = await applyUserDeleteCascade(
      user.uid,
      cascade,
      groups.value,
      folders.value,
      updateGroup,
      updateFolder
    )
    if (cascade.groupIds.length > 0) await fetchGroups()
    if (cascade.folderIds.length > 0) await fetchFolders()
    if (writes > 0) console.log(`🧹 [handleDeleteUser] cleaned ${writes} reference(s) to ${user.uid}`)
  },
})

/** What still names the user queued for deletion — drives the dialog warning. */
const referencesLosingUser = computed(() => {
  if (!userToDelete.value) return { groupIds: [], folderIds: [] }
  return planUserDeleteCascade(userToDelete.value.uid, groups.value, folders.value)
})

const deleteUserWarning = computed(() => {
  const { groupIds, folderIds } = referencesLosingUser.value
  const parts: string[] = []
  if (groupIds.length) parts.push(`${groupIds.length} กลุ่ม`)
  if (folderIds.length) parts.push(`${folderIds.length} โฟลเดอร์ที่ดูแล`)
  return parts.join(' และ ')
})

const { showToast } = useAppToast()

// Debug: Log state changes
watch(() => showUserModal.value, (newVal) => {
  console.log(`🪟 [UserModal] ${newVal ? 'OPENED' : 'CLOSED'}`, selectedUser.value)
})

watch(() => showConfirmDialog.value, (newVal) => {
  console.log(`⚠️ [ConfirmDialog] ${newVal ? 'OPENED' : 'CLOSED'}`, userToDelete.value)
})

watch(() => loading.value, (newVal) => {
  console.log(`⏳ [Loading] ${newVal ? 'STARTED' : 'FINISHED'}`)
})

watch(() => users.value.length, (newLen) => {
  console.log(`👥 [Users] Loaded ${newLen} users`)
})

// Filters
const searchQuery = ref('')
const filterRole = ref<string | null>(null)
const filterCompany = ref<string | null>(null)
const filterGroup = ref<string | null>(null)
const filterActive = ref<boolean | null>(null)

/**
 * Column definitions for DataTable
 * - Name+Email combined display
 * - Role badge (styled by role: admin, moderator, user)
 * - Company
 * - Groups badges (comma-separated to individual badges)
 * - Status toggle switch (green when enabled)
 * - Actions (icons only)
 */
const columns = [
  { key: 'name', label: 'ชื่อ', sortable: true, width: '180px', isNameColumn: true },
  { key: 'role', label: 'บทบาท', sortable: true, width: '95px', isRoleColumn: true },
  { key: 'company', label: 'บริษัท', sortable: true, width: '105px', align: 'center' as const },
  { key: 'groups', label: 'กลุ่ม', width: '130px' },
  { key: 'isActive', label: 'สถานะ', sortable: true, width: '85px', isStatusColumn: true },
]

/**
 * Rows for the table. DataTable's name column reads `item.name`; users no
 * longer store one, so the row carries the joined name for display and sort
 * only — it is never written back.
 */
/** "สมชาย ใจดี (somchai@gmail.com)", or the email alone when there is no name. */
const nameWithEmail = (user: User | null | undefined): string => {
  if (!user) return ''
  const name = fullName(user)
  return name ? `${name} (${user.email})` : user.email
}

const tableRows = computed(() =>
  filteredUsers.value.map(user => ({ ...user, name: fullName(user) || '—' }))
)

/** Groups for the filter dropdown, by name. */
const sortedGroups = computed(() => [...groups.value].sort((a, b) => a.name.localeCompare(b.name)))

/**
 * Filter and search users
 */
const filteredUsers = computed(() => {
  return users.value.filter(user => {
    // Search filter
    if (searchQuery.value) {
      const query = searchQuery.value.toLowerCase()
      const matches =
        user.email.toLowerCase().includes(query) ||
        fullName(user).toLowerCase().includes(query)
      if (!matches) return false
    }

    // Role filter
    if (filterRole.value && user.role !== filterRole.value) {
      return false
    }

    // Company filter
    if (filterCompany.value && user.company !== filterCompany.value) {
      return false
    }

    // Group filter — membership read from the user's own groups[], the side
    // access control enforces (BUG-005)
    if (filterGroup.value && !(user.groups ?? []).includes(filterGroup.value)) {
      return false
    }

    // Active status filter
    if (filterActive.value !== null && user.isActive !== filterActive.value) {
      return false
    }

    return true
  })
})

/**
 * Save handler for Edit User modal.
 *
 * Splits the form payload into two writes:
 *   1. updateUser(uid, { firstName, lastName, company, role, groups })
 *   2. applyFolderAssignments — syncs `assignedModerators` on each affected folder
 *      based on role transition (see docs/OPERATIONS/edit-user-form-plan.md).
 */
/**
 * Demoting a moderator strips every folder they manage, and promoting them
 * back restores nothing — no history is kept. That is intended, but the form
 * never said so, so the assignments just vanished. [BUG-027]
 */
const pendingSave = ref<UserFormSubmitPayload | null>(null)
const showDemoteDialog = ref(false)

const foldersLostOnDemote = (payload: UserFormSubmitPayload): number => {
  const currentRole = payload.user.role ?? payload.previousRole
  if (payload.previousRole !== 'moderator' || currentRole === 'moderator') return 0
  return folders.value.filter(f => (f.assignedModerators ?? []).includes(payload.user.uid ?? '')).length
}

const demoteFolderCount = computed(() =>
  pendingSave.value ? foldersLostOnDemote(pendingSave.value) : 0
)

const handleSaveUser = async (payload: UserFormSubmitPayload) => {
  if (foldersLostOnDemote(payload) > 0) {
    pendingSave.value = payload
    showDemoteDialog.value = true
    return
  }
  await performSaveUser(payload)
}

const confirmDemote = async () => {
  const payload = pendingSave.value
  showDemoteDialog.value = false
  pendingSave.value = null
  if (payload) await performSaveUser(payload)
}

const performSaveUser = async (payload: UserFormSubmitPayload) => {
  const { user, selectedFolderIds, previousRole } = payload
  if (!user.uid) {
    console.error('❌ [handleSaveUser] Missing uid in payload')
    return
  }

  // Capture groups before the write — selectedUser is the pre-edit record.
  const previousGroups = selectedUser.value?.groups ?? []

  try {
    await updateUser(user.uid, {
      firstName: user.firstName,
      lastName: user.lastName,
      company: user.company,
      role: user.role,
      groups: user.groups,
    })

    const currentRole = user.role ?? previousRole
    const diff = diffFolderAssignments(
      user.uid,
      previousRole,
      currentRole,
      selectedFolderIds,
      folders.value
    )
    const writes = await applyFolderAssignments(
      user.uid,
      diff,
      folders.value,
      updateFolder
    )
    if (writes > 0) {
      await fetchFolders()
    }

    // Keep group.members[] in sync with this user's groups[] — access control
    // reads groups[], but GroupViewModal/PermissionsPage read members[]. [BUG-005]
    const groupDiff = diffIds(previousGroups, user.groups ?? [])
    const groupWrites = await applyUserGroupsSync(user.uid, groupDiff, groups.value, updateGroup)
    if (groupWrites > 0) {
      await fetchGroups()
    }

    showUserModal.value = false
    showToast('แก้ไขผู้ใช้เรียบร้อยแล้ว')
  } catch (error) {
    console.error('❌ [handleSaveUser] Error:', error)
    showToast('เกิดข้อผิดพลาดในการบันทึกผู้ใช้', 'error')
  }
}

/**
 * Custom toggle with toast (page-specific override). Goes through the server
 * so the change is audited with the verified admin as actor.
 */
const confirmToggleActive = async () => {
  if (!userToToggle.value) return
  const user = userToToggle.value
  const newStatus = !user.isActive
  try {
    await setUserActive(user.uid, newStatus)
    showToggleDialog.value = false
    showToast(
      newStatus
        ? `เปิดใช้งาน ${userLabel(user)} เรียบร้อยแล้ว`
        : `ปิดใช้งาน ${userLabel(user)} เรียบร้อยแล้ว`
    )
    userToToggle.value = null
  } catch (error) {
    console.error('❌ Error toggling user status:', error)
    showToggleDialog.value = false
    showToast('เกิดข้อผิดพลาดในการเปลี่ยนสถานะผู้ใช้', 'error')
    userToToggle.value = null
  }
}

const clearFilters = () => {
  searchQuery.value = ''
  filterRole.value = null
  filterCompany.value = null
  filterGroup.value = null
  filterActive.value = null
}

/**
 * Download exactly the rows the filters leave on screen. The file name carries
 * the company / group filter so two downloads side by side stay told apart.
 */
const downloadUsers = () => {
  const company = filterCompany.value
  const group = groups.value.find(g => g.id === filterGroup.value)?.name
  const parts = ['streamhub-users', company, group && fileNamePart(group), csvDateStamp()].filter(Boolean)
  downloadCsv(`${parts.join('-')}.csv`, usersCsv(filteredUsers.value, groups.value))
}

const downloadingAccess = ref(false)

/**
 * Who can open each dashboard, every dashboard in one file — the One Data
 * team lays it next to the PIC sheet, which covers 17 tools at once. Not cut
 * by the filters above: a user missing from the file would read as "has no
 * access" rather than "was filtered out". Dashboards load on click, fresh, so
 * the file describes grants as saved right now.
 */
const downloadAllAccess = async () => {
  if (downloadingAccess.value) return
  downloadingAccess.value = true
  try {
    await fetchDashboards()
    const csv = allDashboardsAccessCsv({
      dashboards: dashboards.value,
      folders: folders.value,
      users: users.value,
      groups: groups.value,
      isExpiredFn: isExpired,
    })
    downloadCsv(`streamhub-access-all-${csvDateStamp()}.csv`, csv)
  } catch (error) {
    console.error('Error exporting dashboard access:', error)
  } finally {
    downloadingAccess.value = false
  }
}

/**
 * Action buttons for table rows
 */
const actions = [
  {
    label: 'แก้ไข',
    icon: '✏️',
    onClick: handleEditUser,
    variant: 'primary' as const,
  },
  {
    label: 'ลบ',
    icon: '🗑️',
    onClick: handleDeleteUser,
    variant: 'danger' as const,
  },
]

onMounted(async () => {
  try {
    console.log('🚀 [Lifecycle] onMounted - Starting to fetch users...')
    await Promise.all([
      fetchUsers(),
      fetchCompanies(),
      fetchRegions(),
      fetchFolders(),
      fetchGroups(),
    ])
    console.log('✅ [Lifecycle] onMounted - Users fetched successfully')
  } catch (error) {
    console.error('❌ [Lifecycle] Error loading users:', error)
  }
})

const folderTree = computed(() => buildFolderTree(folders.value))

/**
 * Group names for the table. `users.groups[]` holds ids, and the column used to
 * print them raw — `marketing` where every other screen says "Marketing", and
 * a rename never reached this table. Deleted-group ids are dropped.
 */
const groupChipsOf = (ids: string[] | undefined) => userGroupChips(ids, groups.value, [], Infinity).shown

/** Colour follows the group id, so it survives a rename. */
const GROUP_COLOURS = new Set(['sales', 'finance', 'operations', 'marketing', 'it', 'hr'])
const groupBadgeClass = (id: string) => GROUP_COLOURS.has(id) ? `group-badge--${id}` : ''
</script>

<template>
  <PageLayout
    :folders="folderTree"
    :allow-search="true"
    :breadcrumbs="breadcrumbs"
  >
    <AdminPageContent>
      <template #header>
        <h1 class="page-header__title">จัดการผู้ใช้</h1>
        <div class="page-header__actions">
          <button
            type="button"
            class="page-header-action-btn"
            :disabled="filteredUsers.length === 0"
            :title="`ดาวน์โหลดรายชื่อ ${filteredUsers.length} คนตามตัวกรอง (CSV)`"
            @click="downloadUsers"
          >
            📥 ดาวน์โหลดรายชื่อ
          </button>
          <button
            type="button"
            class="page-header-action-btn"
            :disabled="downloadingAccess || users.length === 0"
            title="ทุกคนที่เปิดแต่ละแดชบอร์ดได้ ทุกแดชบอร์ดในไฟล์เดียว ไม่รวมที่เก็บถาวร ไม่ขึ้นกับตัวกรอง (CSV)"
            @click="downloadAllAccess"
          >
            📥 {{ downloadingAccess ? 'กำลังเตรียมไฟล์…' : 'ดาวน์โหลดสิทธิ์ทุกแดชบอร์ด' }}
          </button>
        </div>
      </template>

      <template #filters>
        <div class="filter-group">
          <input
            id="user-search"
            v-model="searchQuery"
            type="text"
            name="user-search"
            aria-label="ค้นหาตามอีเมล หรือ ชื่อ"
            class="theme-form-input"
            placeholder="ค้นหาตามอีเมล หรือ ชื่อ..."
            autocomplete="off"
          >
        </div>
        <div class="filter-group">
          <select id="user-filter-role" v-model="filterRole" name="user-filter-role" aria-label="กรองตามบทบาท" class="theme-form-select">
            <option :value="null">-- บทบาททั้งหมด --</option>
            <option value="admin">Admin</option>
            <option value="moderator">Moderator</option>
            <option value="user">User</option>
          </select>
        </div>
        <div class="filter-group">
          <CompanyDropdownFilter
            v-model="filterCompany"
            :companies="companies"
            :regions="regions"
            :show-icon="false"
            placeholder="-- ทุกบริษัท --"
          />
        </div>
        <div class="filter-group">
          <select id="user-filter-group" v-model="filterGroup" name="user-filter-group" aria-label="กรองตามกลุ่ม" class="theme-form-select">
            <option :value="null">-- ทุกกลุ่ม --</option>
            <option v-for="group in sortedGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
          </select>
        </div>
        <div class="filter-group">
          <select id="user-filter-status" v-model="filterActive" name="user-filter-status" aria-label="กรองตามสถานะ" class="theme-form-select">
            <option :value="null">-- สถานะทั้งหมด --</option>
            <option :value="true">เปิดใช้งาน</option>
            <option :value="false">ปิดใช้งาน</option>
          </select>
        </div>
        <button class="theme-btn theme-btn--ghost" @click="clearFilters">
          🔄 ล้างตัวกรอง
        </button>
      </template>

      <template #table>
        <DataTable
          :columns="columns"
          :data="tableRows"
          :loading="loading"
          :actions="actions"
          empty-message="ไม่พบผู้ใช้"
          @toggle-active="handleToggleActive"
        >
          <template #cell-groups="{ item }">
            <div class="group-badges">
              <span
                v-for="chip in groupChipsOf(item.groups)"
                :key="chip.id"
                class="group-badge"
                :class="groupBadgeClass(chip.id)"
              >{{ chip.name }}</span>
            </div>
          </template>
        </DataTable>
      </template>

      <!-- Edit User Form Modal -->
      <FormModal
        v-model="showUserModal"
        title="แก้ไขผู้ใช้"
        :loading="loading"
        @save="userFormRef?.submit()"
        @cancel="showUserModal = false"
      >
        <UserForm ref="userFormRef" :user="selectedUser" @submit="handleSaveUser" />
      </FormModal>

      <!-- Delete Confirmation Dialog -->
      <ConfirmDialog
        :is-open="showConfirmDialog"
        title="ลบผู้ใช้"
        :message="deleteUserWarning
          ? `${nameWithEmail(userToDelete)} ถูกอ้างอิงอยู่ใน ${deleteUserWarning} — ลบแล้วจะถอดออกจากที่เหล่านั้นด้วย ยืนยันหรือไม่?`
          : `คุณแน่ใจว่าต้องการลบผู้ใช้ ${nameWithEmail(userToDelete)} หรือไม่?`"
        :loading="loading"
        @confirm="confirmDeleteUser"
        @cancel="showConfirmDialog = false"
      />

      <!-- Toggle Active Confirmation Dialog -->
      <ConfirmDialog
        :is-open="showDemoteDialog"
        title="ถอดสิทธิ์ผู้ดูแลโฟลเดอร์"
        :message="`${fullName(pendingSave?.user) || 'ผู้ใช้รายนี้'} ดูแลอยู่ ${demoteFolderCount} โฟลเดอร์ — เปลี่ยนบทบาทแล้วจะถูกถอดออกจากทุกโฟลเดอร์ และเลื่อนกลับเป็น moderator ภายหลังจะไม่ได้คืนอัตโนมัติ ยืนยันหรือไม่?`"
        confirm-text="ยืนยัน"
        :is-danger="true"
        :loading="loading"
        @confirm="confirmDemote"
        @cancel="showDemoteDialog = false; pendingSave = null"
      />

      <ConfirmDialog
        :is-open="showToggleDialog"
        :title="userToToggle?.isActive ? 'ปิดใช้งานผู้ใช้' : 'เปิดใช้งานผู้ใช้'"
        :message="userToToggle?.isActive
          ? `คุณแน่ใจว่าต้องการปิดใช้งาน ${nameWithEmail(userToToggle)} หรือไม่? ผู้ใช้จะไม่สามารถเข้าสู่ระบบได้`
          : `คุณแน่ใจว่าต้องการเปิดใช้งาน ${nameWithEmail(userToToggle)} หรือไม่?`"
        :loading="loading"
        :is-danger="userToToggle?.isActive"
        :confirm-text="userToToggle?.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'"
        @confirm="confirmToggleActive"
        @cancel="showToggleDialog = false; userToToggle = null"
      />
    </AdminPageContent>
  </PageLayout>
</template>

<style scoped>
.page-header__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-sm);
}

.group-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  justify-content: center;
}

.group-badge {
  display: inline-block;
  padding: 0.375rem 0.75rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  background-color: #e0e7ff;
  color: #3730a3;
}

.group-badge--sales { background-color: #fecaca; color: #991b1b; }
.group-badge--finance { background-color: #bfdbfe; color: #1e40af; }
.group-badge--operations { background-color: #bbf7d0; color: #065f46; }
.group-badge--marketing { background-color: #fed7aa; color: #92400e; }
.group-badge--it { background-color: #e9d5ff; color: #6b21a8; }
.group-badge--hr { background-color: #fce7f3; color: #be185d; }
</style>
