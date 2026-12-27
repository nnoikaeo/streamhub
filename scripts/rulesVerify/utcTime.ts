/**
 * A UTC timestamp as nanoseconds, or null when it is not one (F153).
 *
 * The one accepted form is what the Rules API and `toISOString()` write: `Z`,
 * and up to nine decimals. `Date.parse` alone is not enough: it turns 30
 * February into 2 March and drops everything below a millisecond.
 */
export function parseUtc(value: unknown): bigint | null {
  const match = typeof value === 'string' ? /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value) : null
  if (!match) return null
  const ms = Date.parse(`${match[1]}Z`)
  // A date that does not exist comes back as another one
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== match[1]) return null
  return BigInt(ms) * 1_000_000n + BigInt((match[2] ?? '').padEnd(9, '0'))
}
