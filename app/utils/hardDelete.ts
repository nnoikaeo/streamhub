/**
 * Hard delete is closed for these collections, for every role.
 *
 * `firestore.rules` denies the delete; this list keeps the client from asking.
 * Closing it here as well means no page can offer a delete that is bound to
 * fail, and no follow-up write (a reference cleanup, say) can start after one.
 * Folders include empty ones. Other collections (groups, tags, companies,
 * regions) are not affected.
 *
 * Marking a folder inactive is NOT a substitute: it does not control access.
 */
export const HARD_DELETE_CLOSED = ['users', 'dashboards', 'folders'] as const

export type HardDeleteClosedResource = (typeof HARD_DELETE_CLOSED)[number]

export const isHardDeleteClosed = (resourceName: string): resourceName is HardDeleteClosedResource =>
  (HARD_DELETE_CLOSED as readonly string[]).includes(resourceName)

/** What each page tells the person who comes looking for the delete button. */
export const HARD_DELETE_NOTICES: Record<HardDeleteClosedResource | 'explorer', string> = {
  users: 'ปิดการลบผู้ใช้ชั่วคราว — หากต้องการหยุดการเข้าใช้งาน ให้ปิดสถานะบัญชีแทน',
  dashboards: 'ปิดการลบแดชบอร์ดชั่วคราว — แดชบอร์ดที่ไม่ใช้แล้ว ให้เปิดแดชบอร์ดนั้นแล้วเลือก "เก็บถาวร" จากเมนู ⋯',
  folders: 'ปิดการลบโฟลเดอร์ชั่วคราว รวมถึงโฟลเดอร์ว่าง — โฟลเดอร์ว่างจะยังคงอยู่ไปก่อน',
  explorer: 'ปิดการลบโฟลเดอร์และแดชบอร์ดชั่วคราว — โฟลเดอร์ว่างจะยังคงอยู่ไปก่อน ส่วนแดชบอร์ดที่ไม่ใช้แล้วให้เก็บถาวรจากหน้าแดชบอร์ด',
}
