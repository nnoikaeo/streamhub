/**
 * JSON that refuses an object with the same key twice (P0-1 PR-0c.1, F26).
 *
 * `JSON.parse` and `response.json()` keep the last of two equal keys without a
 * word, so a tokeninfo answer carrying `"email"` twice would be read by
 * whichever value came last. The text is scanned first, by the RFC 8259
 * grammar, and every object's keys are compared after unescaping — `"email"`
 * and `"email"` are the same key. Only text that passes the scan reaches
 * `JSON.parse`.
 *
 * Errors carry a fixed code and never quote the input.
 */

export type StrictJsonFailure = 'JSON_TOO_LARGE' | 'JSON_SYNTAX' | 'JSON_DUPLICATE_KEY' | 'JSON_TOO_DEEP'

export class StrictJsonError extends Error {
  override name = 'StrictJsonError'
  constructor(readonly code: StrictJsonFailure) {
    super(`Rejected JSON (${code})`)
  }
}

const MAX_BYTES = 64 * 1024
const MAX_DEPTH = 32
const WS = new Set([' ', '\t', '\n', '\r'])
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
// A JSON string token: no raw control characters, only the escapes JSON allows.
// The control-character range is the grammar itself (RFC 8259 § 7), not a slip.
// eslint-disable-next-line no-control-regex
const STRING = /"(?:[^"\\\u0000-\u001f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"/y

export function parseStrictJson(text: string): unknown {
  if (text.length > MAX_BYTES) throw new StrictJsonError('JSON_TOO_LARGE')
  let i = 0

  const fail = (code: StrictJsonFailure = 'JSON_SYNTAX'): never => {
    throw new StrictJsonError(code)
  }
  const skip = () => {
    while (i < text.length && WS.has(text[i]!)) i++
  }
  const match = (re: RegExp): string => {
    re.lastIndex = i
    const m = re.exec(text)
    if (!m) return fail()
    i += m[0].length
    return m[0]
  }
  const literal = (word: string) => {
    if (text.startsWith(word, i)) i += word.length
    else fail()
  }

  const value = (depth: number): void => {
    if (depth > MAX_DEPTH) fail('JSON_TOO_DEEP')
    skip()
    const c = text[i]
    if (c === '{') {
      i++
      const keys = new Set<string>()
      skip()
      if (text[i] === '}') {
        i++
        return
      }
      for (;;) {
        skip()
        if (text[i] !== '"') fail()
        const key = JSON.parse(match(STRING)) as string
        if (keys.has(key)) fail('JSON_DUPLICATE_KEY')
        keys.add(key)
        skip()
        if (text[i] !== ':') fail()
        i++
        value(depth + 1)
        skip()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === '}') {
          i++
          return
        }
        fail()
      }
    }
    if (c === '[') {
      i++
      skip()
      if (text[i] === ']') {
        i++
        return
      }
      for (;;) {
        value(depth + 1)
        skip()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') {
          i++
          return
        }
        fail()
      }
    }
    if (c === '"') return void match(STRING)
    if (c === 't') return literal('true')
    if (c === 'f') return literal('false')
    if (c === 'n') return literal('null')
    match(NUMBER)
  }

  value(0)
  skip()
  if (i !== text.length) fail()
  return JSON.parse(text)
}
