/**
 * A profile's stored `isActive`, as the audit records it: `true`, `false`, or
 * `null` when the field is missing or not a boolean.
 *
 * `null` is kept apart from `false` on purpose. Readers disagree about a doc
 * without the field — login refuses only `isActive === false`, while
 * `requireActiveAdmin`, `checkDashboardAccess` and the embed route refuse
 * anything not truthy — so it is neither on nor off, and a status change from
 * it must be written (and audited) rather than read as "already off".
 */
export function storedActiveStatus(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}
