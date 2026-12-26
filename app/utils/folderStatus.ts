/**
 * What a folder's stored `isActive` means — for display and filtering only.
 * It never decides access.
 *
 * Only `false` is inactive. A folder without the field is active. Any other
 * stored value (null, a string, a number, …) is bad data and gets a status of
 * its own, so it is never read as active or inactive by coercion.
 */
export type FolderStatus = 'active' | 'inactive' | 'invalid'

export const FOLDER_STATUS_LABELS: Record<FolderStatus, string> = {
  active: 'เปิดใช้งาน',
  inactive: 'ปิดใช้งาน',
  invalid: 'ข้อมูลผิดปกติ',
}

export function folderStatus(folder: { isActive?: unknown }): FolderStatus {
  // Firestore cannot store undefined, so undefined always means "no field"
  if (folder.isActive === undefined || folder.isActive === true) return 'active'
  return folder.isActive === false ? 'inactive' : 'invalid'
}

/** `null` is the "all" filter: every folder, invalid ones included. */
export const matchesFolderStatus = (folder: { isActive?: unknown }, filter: FolderStatus | null): boolean =>
  filter === null || folderStatus(folder) === filter
