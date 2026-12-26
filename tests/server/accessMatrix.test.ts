/**
 * The access-matrix fixture against the server's view decision (A10).
 *
 * Every dashboard × principal cell in tests/fixtures/accessMatrix.ts, checked
 * for `allowed`, the typed `code` (A7) and the `reason` text the 403 responses
 * carry. The previous commit ran the same `allowed` + `reason` expectations
 * against the old `server/utils/companyAccess.ts`; they still hold here, so
 * the move changed nothing except the cases marked `changedFrom`.
 */

import { describe, it, expect } from 'vitest'
import { canOpenEmbed, checkDashboardAccess, isArchiveBlocked } from '../../shared/utils/dashboardAccess'
import {
  PRINCIPAL_IDS,
  dashboards,
  folders,
  principals,
  isAllowCode,
  type ExpectedViewCode,
} from '../fixtures/accessMatrix'

/** The reason text each code has always carried. */
const LEGACY_REASON: Record<ExpectedViewCode, RegExp> = {
  ADMIN: /^Admin access$/,
  MODERATOR_SCOPE: /^Moderator-managed folder$/,
  DASHBOARD_GRANT: /^Dashboard access$/,
  FOLDER_GRANT: /^Inherited from folder: .+$/,
  ADMIN_REVOKED: /^Access revoked$/,
  REVOKED: /^Access revoked or expired$/,
  EXPIRED: /^Access revoked or expired$/,
  FOLDER_RESTRICTED: /^Restricted by folder: .+$/,
  NO_GRANT: /^No matching access rule$/,
  FOLDER_CYCLE: /^Folder chain has a cycle$/,
}

const cells = dashboards.flatMap(d => PRINCIPAL_IDS.map(p => ({ d, p, code: d.expected.server[p] })))

describe('access matrix — server view decision', () => {
  it.each(cells.filter(c => !c.d.changedFrom))('$d.id × $p → $code', ({ d, p, code }) => {
    const result = checkDashboardAccess(d, principals[p], folders)
    expect(result.code).toBe(code)
    expect(result.allowed).toBe(isAllowCode(code))
    expect(result.reason).toMatch(LEGACY_REASON[code])
  })

  // The one behaviour PR-0b changes: these used to hang until the function
  // timed out (no answer at all). Now they are refused, with a code.
  it.each(cells.filter(c => c.d.changedFrom))('$d.id × $p → $code (was: $d.changedFrom)', ({ d, p, code }) => {
    const result = checkDashboardAccess(d, principals[p], folders)
    expect(result.code).toBe(code)
    expect(result.allowed).toBe(isAllowCode(code))
  })
})

/**
 * Opening the report = the view decision, then the archive. The view decision
 * itself must not move: the effective-access audit counts on it.
 */
describe('access matrix — canOpenEmbed', () => {
  it.each(cells)('$d.id × $p: live as view, archived for an admin only', ({ d, p }) => {
    const user = principals[p]
    const live = { ...d, isArchived: false }
    const archived = { ...d, isArchived: true }
    const view = checkDashboardAccess(d, user, folders)

    expect(checkDashboardAccess(archived, user, folders)).toEqual(view)
    expect(canOpenEmbed(live, user, folders)).toEqual(view)

    if (view.allowed && user.role !== 'admin') {
      expect(canOpenEmbed(archived, user, folders)).toEqual({ allowed: false, code: 'ARCHIVED', reason: 'Dashboard is archived' })
    } else {
      // An admin as before; a refusal keeps its own reason and never mentions the archive
      expect(canOpenEmbed(archived, user, folders)).toEqual(view)
    }
  })

  it.each([
    ['true', true, true], ['a truthy non-boolean', 'yes', true],
    ['false', false, false], ['no field', undefined, false], ['null', null, false],
  ])('isArchived %s', (_label, isArchived, blocked) => {
    expect(isArchiveBlocked({ isArchived }, { role: 'user' })).toBe(blocked)
    expect(isArchiveBlocked({ isArchived }, { role: 'moderator' })).toBe(blocked)
    expect(isArchiveBlocked({ isArchived }, { role: 'admin' })).toBe(false)
  })
})
