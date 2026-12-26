/**
 * The effective-access report as text. Counts, fixed codes and labels only —
 * the report object holds no email, uid, name, URL or free-text field value,
 * so neither can this.
 */

import type { AccessReport, Outcome } from './effectiveAccess'
import type { ReadStats } from './readOnlySource'

export interface ReportMeta {
  target: string
  startedAt: string
  finishedAt: string
  reads: ReadStats
}

const kv = (rec: Record<string, number | undefined>) =>
  Object.entries(rec).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ') || '—'
const oc = (o: Outcome) => `${o.allowed}/${o.denied}/${o.undetermined}`

export function formatReport(r: AccessReport, meta: ReportMeta): string {
  const out: string[] = []
  const line = (s = '') => out.push(s)
  const inv = r.inventory

  line(`Effective access audit — ${meta.target} — read-only`)
  line(`Read ${meta.startedAt} → ${meta.finishedAt} · ${meta.reads.queries} queries, ${meta.reads.documentsReturned} documents returned, ~${meta.reads.estimatedBilledReads} billed reads (estimate)`)
  line('The four collections are read one after another, not as one snapshot: a permission changed during the run can show half-applied.')
  line('StreamHub policy only: access to the Looker report or Google Sheet by its own URL is set on Google\'s side and not measured.')
  line('Decisions = the server\'s view decision (checkDashboardAccess) on the data as stored. Strict viewers = those allowed whose isActive === true.')
  line('The view decision does not read the account status. The embed routes do: since PR-1a only isActive === true gets in; without PR-1a they refuse only on !isActive, so a malformed truthy status gets in too.')
  line('This report cannot tell which version is deployed. Accounts with such a status are NOT in the strict counts; they are shown apart as "malformed-status access".')
  line('Since PR-1a those routes open an archived dashboard for admins only. The view decision does not read isArchived, so archived dashboards are listed apart, not dropped.')
  line()
  line('## Inventory')
  line(`Dashboards ${inv.dashboards.total} (active ${inv.dashboards.active}, archived ${inv.dashboards.archived}) · by type: ${kv(inv.dashboards.byType)}`)
  line(`Folders ${inv.folders} · Groups ${inv.groups}`)
  for (const [role, c] of Object.entries(inv.users)) {
    line(`Users ${role}: active ${c.active}, disabled ${c.disabled}, status missing ${c.missing}, status malformed truthy ${c.malformedTruthy} / falsy ${c.malformedFalsy}`)
  }
  line()
  line('## Per dashboard (active users unless stated)')
  line('label | type | archived | strict viewers admin/mod/user/other = total | by code | denied | undetermined | not active: disabled · missing · malformed truthy · malformed falsy (allowed/denied/undetermined) | malformed-status allowed admin/mod/user/other | on malformed data | strict non-admin / role-user viewers | own grants pub/usr/grp/co | inheriting (restricting) | revoke · expiry past/future/invalid | folder (structure)')
  for (const d of r.dashboards) {
    const g = d.grants.own
    const x = d.restrictions
    const n = d.notActive
    line([
      d.id ?? d.label, d.type, d.archived ? 'yes' : 'no',
      `${d.strictViewers.admin}/${d.strictViewers.moderator}/${d.strictViewers.user}/${d.strictViewers.otherRole} = ${d.strictViewers.total}`,
      kv(d.strictViewersBy), kv(d.deniedBy), String(d.undetermined),
      `${oc(n.disabled)} · ${oc(n.missing)} · ${oc(n.malformedTruthy)} · ${oc(n.malformedFalsy)}`,
      `${d.malformedStatusAllowed.admin}/${d.malformedStatusAllowed.moderator}/${d.malformedStatusAllowed.user}/${d.malformedStatusAllowed.otherRole}`,
      String(d.decidedOnMalformedData),
      `${d.strictViewerStatus.nonAdmin} / ${d.strictViewerStatus.roleUser}`,
      g ? `${g.public ? 'Y' : '-'}/${g.directUsers}/${g.directGroups}/${g.companies}` : 'malformed',
      `${d.grants.inheritingFolders} (${x.restrictingFolders})`,
      `${x.revoked} · ${x.expiry.past}/${x.expiry.future}/${x.expiry.invalid}`,
      d.folder,
    ].join(' | '))
  }
  line()
  line('## Malformed-status access (allowed by the view decision, outside the strict counts; refused by the embed routes since PR-1a)')
  const ms = r.malformedStatusAccess
  line(`Accounts with a malformed truthy isActive: ${kv(ms.accounts)}`)
  line(`Non-archived dashboard cells the view decision allows them: ${kv(ms.allowedCells)} · dashboards reached: ${ms.dashboards}`)
  line()
  line('## Dashboards each strictly active user can open (non-archived; users with an undetermined cell left out)')
  for (const [role, s] of Object.entries(r.perUser)) {
    line(`${role}: ${s.users} users · none ${s.zero} · min ${s.min} · median ${s.median} · max ${s.max} · incomplete ${s.incomplete}`)
  }
  line()
  line('## Highlights (non-archived)')
  const h = r.highlights
  line(`No grant of its own, yet opened by non-admins: ${h.effectiveWithoutOwnGrant.length}${h.effectiveWithoutOwnGrant.map(e => `\n  ${e.label}: ${kv(e.via)}`).join('')}`)
  line(`No strict non-admin viewer: ${h.noStrictNonAdminViewer.length} ${h.noStrictNonAdminViewer.join(' ')} · undetermined: ${h.strictNonAdminViewerUndetermined.length} ${h.strictNonAdminViewerUndetermined.join(' ')}`)
  line(`  …of which the view decision allows a malformed-status non-admin account: ${h.onlyMalformedStatusNonAdminAccess.length} ${h.onlyMalformedStatusNonAdminAccess.join(' ')}`)
  line(`No strict role-user viewer: ${h.noStrictRoleUserViewer.length} ${h.noStrictRoleUserViewer.join(' ')} · undetermined: ${h.strictRoleUserViewerUndetermined.length} ${h.strictRoleUserViewerUndetermined.join(' ')}`)
  line(`  …of which the view decision allows a malformed-status role-user account: ${h.onlyMalformedStatusRoleUserAccess.length} ${h.onlyMalformedStatusRoleUserAccess.join(' ')}`)
  line(`Admin × dashboard cells denied by an explicit revoke: ${h.revokedAdminCells}`)
  line(`Cells denied by FOLDER_CYCLE (bad folder data): ${h.folderCycleCells}`)
  line()
  line('## Folder integrity')
  const f = r.folders
  line(`Folders ${f.total} · inactive ${f.inactive} · roots ${f.roots}`)
  line(`Self-parent: ${f.selfParent.length} ${f.selfParent.join(' ')}`)
  line(`On a cycle: ${f.onCycle.length} ${f.onCycle.join(' ')} · below a cycle: ${f.belowCycle}`)
  line(`Missing parent (incl. a parent link of the wrong type): ${f.missingParent.length} ${f.missingParent.join(' ')}`)
  line('Depth and subtrees are by structure: a parent link that is not a string (false, 0, …) has no depth, nor do its descendants.')
  line(`Depth: max ${f.depth.max ?? '—'} · histogram ${kv(f.depth.histogram)} · undetermined ${f.depth.undetermined}`)
  for (const s of f.subtrees) line(`  subtree ${s.root}: height ${s.height}, folders ${s.folders}, dashboards ${s.dashboards}`)
  line(`Dashboards with no folderId: ${f.dashboardsWithoutFolder} · in a folder that does not exist: ${f.dashboardsInMissingFolder}`)
  const m = f.moderators
  line(`Moderator assignments ${m.assignments}: user missing ${m.missingUser} · role not moderator ${kv(m.notModeratorRole)} · not active ${m.notActive} · also assigned above ${m.redundant} · redundancy undetermined (on a cycle) ${m.redundancyUndetermined} · folders with an unreadable list ${m.unreadableFolders}`)
  line()
  line('## Client (today) vs server view decision')
  const c = r.clientVsServer
  const total = Object.values(c.cells).reduce((a, b) => a + b, 0)
  line(`${c.scope} — ${total} of ${c.expectedCells} cells`)
  line(`client/server: ${kv(c.cells)}`)
  line(`mismatches by server code: ${kv(c.mismatchByServerCode)}`)
  line()
  line('## Anomalies')
  const a = r.anomalies
  line(`Malformed users: ${kv(a.malformed.users)}`)
  line(`Malformed dashboards: ${kv(a.malformed.dashboards)}`)
  line(`Malformed folders: ${kv(a.malformed.folders)}`)
  line(`Cells where the server check threw (any status): ${a.decisionThrew}`)
  line(`Dashboard grants naming a missing user: ${a.grantsToMissingUsers} · a missing group: ${a.grantsToMissingGroups} · user group refs to missing groups: ${a.userGroupsMissing}`)
  return out.join('\n')
}
