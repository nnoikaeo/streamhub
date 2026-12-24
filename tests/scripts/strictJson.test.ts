/**
 * Duplicate keys are refused before JSON.parse sees the text (P0-1 PR-0c.1,
 * review F26). JSON.parse alone keeps the last value silently.
 */

import { describe, it, expect } from 'vitest'
import { parseStrictJson, StrictJsonError } from '../../scripts/audit/strictJson'

const code = (text: string) => {
  try {
    parseStrictJson(text)
    return 'parsed'
  } catch (e) {
    return e instanceof StrictJsonError ? e.code : 'other'
  }
}

describe('parseStrictJson', () => {
  it('JSON.parse itself would accept a duplicate — the reason this exists', () => {
    expect(JSON.parse('{"email":"a@x","email":"b@x"}')).toEqual({ email: 'b@x' })
  })

  it('parses what JSON.parse parses, when no key repeats', () => {
    const text = '{"a":1,"b":[true,false,null,"x",-1.5e3,{"c":{}}],"d":"\\u00e9\\n"}'
    expect(parseStrictJson(text)).toEqual(JSON.parse(text))
    expect(parseStrictJson(' [ ] ')).toEqual([])
    expect(parseStrictJson('"s"')).toBe('s')
  })

  it.each([
    ['top level', '{"email":"a@x","email":"b@x"}'],
    ['nested', '{"outer":{"k":1,"k":2}}'],
    ['inside an array', '[{"k":1},{"k":1,"k":2}]'],
    ['same key, different escapes', '{"email":"a","\\u0065mail":"b"}'],
    ['escaped quote in key', '{"a\\"b":1,"a\\"b":2}'],
  ])('refuses a duplicate key: %s', (_name, text) => {
    expect(code(text)).toBe('JSON_DUPLICATE_KEY')
  })

  it('allows the same key in sibling objects', () => {
    expect(parseStrictJson('[{"k":1},{"k":2}]')).toEqual([{ k: 1 }, { k: 2 }])
  })

  it.each([
    ['trailing comma', '{"a":1,}'],
    ['single quotes', "{'a':1}"],
    ['raw control character in a string', '{"a":"x\u0001"}'],
    ['bad escape', '{"a":"\\x41"}'],
    ['leading zero', '{"a":01}'],
    ['trailing garbage', '{"a":1} x'],
    ['empty', ''],
    ['unterminated', '{"a":'],
    ['bare word', 'nul'],
  ])('refuses malformed JSON: %s', (_name, text) => {
    expect(code(text)).toBe('JSON_SYNTAX')
  })

  it('refuses very deep or very large input', () => {
    expect(code('['.repeat(40) + ']'.repeat(40))).toBe('JSON_TOO_DEEP')
    expect(code(`"${'a'.repeat(70 * 1024)}"`)).toBe('JSON_TOO_LARGE')
  })

  it('never quotes the input in its error', () => {
    try {
      parseStrictJson('{"secret":"ya29.LEAK","secret":"ya29.LEAK"}')
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('LEAK')
    }
  })
})
