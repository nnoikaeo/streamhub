<script setup lang="ts">
import PageLayout from '~/components/compositions/PageLayout.vue'
import UserForm from '~/components/admin/forms/UserForm.vue'
import { useAdminBreadcrumbs } from '~/composables/useAdminBreadcrumbs'
/**
 * Admin Users Management Page
 *
 * Features:
 * - Display all users in DataTable
 * - "ยกเลิก session" on a disabled account, for when that failed or never ran (PR-1b)
 * - Edit and Toggle Active. Hard delete is closed (see app/utils/hardDelete.ts)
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
 *    - Click toggle → handleToggleActive → showToggleDialog with userToToggle
 * 5. FormModal with UserForm → userFormRef.submit() → validates → handleSaveUser
 * 6. ConfirmDialog → confirmToggleActive
 * 7. Filters: search, role, company, group, active status → filteredUsers computed property
 *
 * COMPONENTS USED:
 * - DataTable: Generic table component (auto-imported from ~/components/admin)
 * - FormModal: Modal wrapper for user form (auto-imported from ~/components/admin)
 * - UserForm: Form component for editing user data (explicitly imported - nested in ~/components/admin/forms/)
 * - ConfirmDialog: Confirmation dialog for the toggle and demote actions (auto-imported from ~/components/admin)
 *
 * COMPOSABLES USED:
 * - useAdminUsers: Fetch and update users, switch their status
 * - useAdminCompanies: Fetch companies for filter dropdown
 * - useAdminFolders: Fetch folders for breadcrumb
 * - useAdminBreadcrumbs: Generate breadcrumb navigation
 */

import { ref, computed, onMounted, watch } from 'vue'
import type { User } from '~/types/dashboard'
import type { UserFormSubmitPayload } from '~/components/admin/forms/UserForm.vue'
import { useAdminUsers, sessionNotice, sessionErrorNotice, type SessionNotice } from '~/composables/useAdminUsers'
import { useAdminCompanies } from '~/composables/useAdminCompanies'
import { useAdminRegions } from '~/composables/useAdminRegions'
import { useAdminFolders } from '~/composables/useAdminFolders'
import { useAdminGroups } from '~/composables/useAdminGroups'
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
const { users, loading, fetchUsers, updateUser, setUserActive, revokeSessions, reloadUsers, listStale, accountRequest } = useAdminUsers()
const { companies, fetchCompanies } = useAdminCompanies()
const { regions, fetchRegions } = useAdminRegions()
const { folders, fetchFolders, updateFolder, buildFolderTree } = useAdminFolders()
const { groups, fetchGroups, updateGroup } = useAdminGroups()
const { dashboards, fetchDashboards } = useAdminDashboards()

// CRUD page state (modal, dialog, handlers) — edit + toggle only
// Note: handleSave from useAdminCrudPage is replaced by a custom handler below
// because UserForm now emits a structured payload (user + folder assignments).
const {
  showFormModal: showUserModal,
  showToggleDialog,
  selectedItem: selectedUser,
  itemToToggle: userToToggle,
  formRef: userFormRef,
  handleEdit: handleEditUser,
  handleToggleActive,
} = useAdminCrudPage<User>({
  idKey: 'uid',
  displayKey: 'email',
  createFn: async () => undefined,
  updateFn: updateUser,
  resourceLabel: 'ผู้ใช้',
})

const { showToast } = useAppToast()
const { isFirestore } = useServiceMode()
const authStore = useAuthStore()

// Debug: Log state changes
watch(() => showUserModal.value, (newVal) => {
  console.log(`🪟 [UserModal] ${newVal ? 'OPENED' : 'CLOSED'}`, selectedUser.value)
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
  // Firebase Auth sessions: nothing to end in JSON mode
  ...(isFirestore ? [{ key: 'session', label: 'Session', width: '130px', align: 'center' as const }] : []),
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
 * One account request at a time, of either kind, its reload included. Guards the
 * handlers as well as the buttons: a dialog may already be open when another
 * request starts. The list button counts too, so an older read cannot land on
 * top of a newer one.
 */
const reloading = ref(false)
const busy = computed(() => reloading.value || accountRequest.value !== null)

/**
 * Custom toggle with toast (page-specific override). Goes through the server
 * so the change is audited with the verified admin as actor.
 */
const confirmToggleActive = async () => {
  if (!userToToggle.value || busy.value) return
  const user = userToToggle.value
  const newStatus = !user.isActive
  const self = user.uid === authStore.user?.uid
  try {
    const report = await setUserActive(user.uid, newStatus)
    if (!report) return
    // Turned back on by somebody else meanwhile: "ปิดใช้งานเรียบร้อย" would be wrong by now
    if (report.revoke?.reason !== 'account-reactivated') {
      showToast(`${newStatus ? 'เปิดใช้งาน' : 'ปิดใช้งาน'} ${userLabel(user)} เรียบร้อยแล้ว${staleSuffix()}`)
    }
    openSessionNotice(user, stale => sessionNotice(report, userLabel(user), self, stale))
  } catch (error) {
    console.error('❌ Error toggling user status:', getErrorStatus(error))
    const told = openSessionNotice(user, stale => sessionErrorNotice(error, 'status', userLabel(user), self, stale))
    if (!told) showToast('เกิดข้อผิดพลาดในการเปลี่ยนสถานะผู้ใช้', 'error')
  } finally {
    showToggleDialog.value = false
    userToToggle.value = null
  }
}

/** The switch in a row. Nothing opens while another account request is running. */
const askToggleActive = (user: User) => {
  if (busy.value) {
    showToast('กำลังดำเนินการรายการก่อนหน้า รอสักครู่แล้วลองใหม่', 'error')
    return
  }
  handleToggleActive(user)
}

const staleSuffix = () => listStale.value ? ' แต่โหลดรายการใหม่ไม่สำเร็จ' : ''

/** Load the list again — reads only, never repeats the change that came before */
const reloadList = async () => {
  if (busy.value) return
  reloading.value = true
  try {
    if (await reloadUsers()) showToast('โหลดรายการล่าสุดแล้ว')
    else showToast('ยังโหลดรายการล่าสุดไม่ได้ ลองใหม่อีกครั้ง', 'error')
  } finally {
    reloading.value = false
  }
}

/**
 * Stays open until the admin closes it — a toast would be gone in seconds. The
 * text follows `listStale`: a list that lands while the dialog is open can make
 * "the latest list is loaded" untrue.
 */
type NoticeText = (stale: boolean) => SessionNotice | null
const sessionNoticeOf = shallowRef<{ user: User, text: NoticeText } | null>(null)
const sessionDialog = computed(() => sessionNoticeOf.value?.text(listStale.value) ?? null)

/** Returns whether there was anything to tell */
const openSessionNotice = (user: User, text: NoticeText): boolean => {
  sessionNoticeOf.value = { user, text }
  return sessionDialog.value !== null
}

/** End a disabled account's sessions: the row's button and the dialog's retry */
const endSessions = async (user: User) => {
  if (busy.value) return
  try {
    const report = await revokeSessions(user.uid)
    if (!report) return
    const told = openSessionNotice(user, stale => sessionNotice(report, userLabel(user), false, stale))
    if (!told) showToast(`ยกเลิก session ของ ${userLabel(user)} แล้ว${staleSuffix()}`)
  } catch (error) {
    console.error('❌ Error ending sessions:', getErrorStatus(error))
    const told = openSessionNotice(user, stale => sessionErrorNotice(error, 'revoke', userLabel(user), false, stale))
    if (!told) showToast('ยกเลิก session ไม่ได้', 'error')
  }
}

const onSessionDialogConfirm = () => {
  const user = sessionNoticeOf.value?.user
  if (user && sessionDialog.value?.canRetry) void endSessions(user)
  else sessionNoticeOf.value = null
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

      <template #summary>
        <HardDeleteNotice resource="users" />
        <div v-if="listStale" class="stale-list" role="alert">
          <span>⚠️ ยังยืนยันไม่ได้ว่าตารางเป็นข้อมูลล่าสุด สถานะที่เห็นอาจเป็นของเดิม</span>
          <button
            type="button"
            class="theme-btn theme-btn--ghost theme-btn--sm"
            :disabled="busy"
            @click="reloadList"
          >
            {{ reloading ? 'กำลังโหลด…' : 'โหลดรายการใหม่' }}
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
          @toggle-active="askToggleActive"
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
          <template #cell-session="{ item }">
            <button
              v-if="item.isActive === false"
              type="button"
              class="theme-btn theme-btn--ghost theme-btn--sm"
              :disabled="busy"
              title="ตัดการเข้าสู่ระบบเดิมของบัญชีที่ปิดอยู่ ทำให้สำเร็จก่อนเปิดบัญชีกลับ"
              @click="endSessions(item)"
            >
              {{ accountRequest?.action === 'revoke' && accountRequest.uid === item.uid ? 'กำลังยกเลิก…' : 'ยกเลิก session' }}
            </button>
            <span v-else>—</span>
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
          : `คุณแน่ใจว่าต้องการเปิดใช้งาน ${nameWithEmail(userToToggle)} หรือไม่?${isFirestore ? ' ถ้ายังไม่ได้ยกเลิก session ให้สำเร็จ session เดิมอาจกลับมาใช้งานได้ ให้กด ยกเลิก session ในแถวนี้ก่อน' : ''}`"
        :loading="busy"
        :is-danger="userToToggle?.isActive"
        :confirm-text="userToToggle?.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'"
        @confirm="confirmToggleActive"
        @cancel="showToggleDialog = false; userToToggle = null"
      />

      <!-- What became of the sessions; closes only when the admin says so -->
      <ConfirmDialog
        :is-open="sessionDialog !== null"
        :title="sessionDialog?.title ?? ''"
        :message="sessionDialog?.message ?? ''"
        :confirm-text="sessionDialog?.canRetry ? 'ลองยกเลิก session อีกครั้ง' : 'รับทราบ'"
        cancel-text="ปิด"
        :hide-cancel="!sessionDialog?.canRetry"
        :loading="busy"
        @confirm="onSessionDialogConfirm"
        @cancel="sessionNoticeOf = null"
      />
    </AdminPageContent>
  </PageLayout>
</template>

<style scoped>
.stale-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing-sm);
  margin-top: var(--spacing-sm);
  font-size: 0.875rem;
}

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
