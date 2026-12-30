/**
 * Replace the entry files in a chunk's `__vite__mapDeps` list with the chunk's
 * own file. Used by the `streamhub:drop-entry-css-from-deps` plugin in
 * nuxt.config.ts — the why is written there.
 *
 * Only the list itself is rewritten: an import or a string somewhere else in
 * the chunk may hold the same name and must stay as it is.
 *
 * Replaced, not removed: the list is read by index (`__vite__mapDeps([0,2,3])`),
 * so deleting an item would shift every later one onto the wrong file. The
 * chunk's own file is already loaded, so preloading it again is a no-op.
 */

/** `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./a.js","./b.css"])))=>…`, as Vite writes it */
const DEPS_LIST = /(const\s+__vite__mapDeps\s*=\s*\(i,\s*m\s*=\s*__vite__mapDeps,\s*d\s*=\s*\(m\.f\s*\|\|\s*\(m\.f\s*=\s*\[)((?:\s*"[^"\\]*"\s*,?)*)(\s*\])/
const ENTRY_CSS = /^"\.\/entry\.[\w-]+\.css"$/

const baseName = (file: string) => file.split('/').pop()!

/** @param entryFiles file names of the entry chunks of this build, e.g. `_nuxt/BYSI1FHL.js` */
export function dropEntryFromDeps(code: string, fileName: string, entryFiles: string[] = []): string {
  if (!/const\s+__vite__mapDeps\s*=/.test(code)) return code
  // A list this cannot read would ship with the entry in it, and nothing else would notice
  if (!DEPS_LIST.test(code)) throw new Error(`${fileName}: the __vite__mapDeps list does not look as expected`)

  const self = `"./${baseName(fileName)}"`
  const entries = new Set(entryFiles.map(file => `"./${baseName(file)}"`))
  // Function replacers: a `$` in a file name is not a replacement pattern
  return code.replace(DEPS_LIST, (_, before: string, list: string, after: string) =>
    before + list.replace(/"[^"\\]*"/g, dep => (ENTRY_CSS.test(dep) || entries.has(dep) ? self : dep)) + after)
}
