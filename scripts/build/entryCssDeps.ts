/**
 * What the build does so that no browser is stuck with an old asset. Used by
 * the `streamhub:*` plugins in nuxt.config.ts — the why is written there.
 *
 * `dropEntryFromDeps` replaces the entry files in a chunk's `__vite__mapDeps`
 * list with the chunk's own file. Only the list itself is rewritten: an import
 * or a string somewhere else in the chunk may hold the same name and must stay
 * as it is.
 *
 * Replaced, not removed: the list is read by index (`__vite__mapDeps([0,2,3])`),
 * so deleting an item would shift every later one onto the wrong file. The
 * chunk's own file is already loaded, so preloading it again is a no-op.
 */

const MAP_NAME = '__vite__mapDeps'
/**
 * The whole declaration, exactly as Vite writes it, and only as the first thing in the chunk, where Vite puts it:
 * `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./a.js","./b.css"])))=>i.map(i=>d[i]);`
 */
const DEPS_LIST = /^(const\s+__vite__mapDeps\s*=\s*\(i,\s*m\s*=\s*__vite__mapDeps,\s*d\s*=\s*\(m\.f\s*\|\|\s*\(m\.f\s*=\s*\[)((?:\s*"[^"\\]*"\s*(?:,(?=\s*")|(?=\])))*)(\s*\]\)\)\)\s*=>\s*i\.map\(\s*\(?i\)?\s*=>\s*d\[i\]\))/
const ENTRY_CSS = /^"\.\/entry\.[\w-]+\.css"$/

const baseName = (file: string) => file.split('/').pop()!

/** @param entryFiles file names of the entry chunks of this build, e.g. `_nuxt/BYSI1FHL.js` */
export function dropEntryFromDeps(code: string, fileName: string, entryFiles: string[] = []): string {
  if (!code.includes(MAP_NAME)) return code
  // Any other shape (`var`, `let`, a function, not at the start) stops the build. Skipped, the list would ship
  // with the entry in it and nothing else would notice (COD-GL08B-03)
  if (!DEPS_LIST.test(code)) throw new Error(`${fileName}: the ${MAP_NAME} list does not look as expected`)

  const self = `"./${baseName(fileName)}"`
  const entries = new Set(entryFiles.map(file => `"./${baseName(file)}"`))
  // Function replacers: a `$` in a file name is not a replacement pattern
  return code.replace(DEPS_LIST, (_, before: string, list: string, after: string) =>
    before + list.replace(/"[^"\\]*"/g, dep => (ENTRY_CSS.test(dep) || entries.has(dep) ? self : dep)) + after)
}

/** The parts of Rollup's asset info that are read here */
interface AssetInfo { names?: string[] }
type AssetFileNames<T extends AssetInfo> = string | ((info: T) => string)

/**
 * Puts `tag` behind the content hash of every stylesheet: `profile.COYe358Z.css` → `profile.COYe358Z-<tag>.css`.
 * Images, fonts and everything else keep the name `base` gives them.
 */
export function tagCssNames<T extends AssetInfo>(base: AssetFileNames<T>, tag: string): (info: T) => string {
  return (info) => {
    const pattern = typeof base === 'string' ? base : base(info)
    if (!info.names?.some(name => name.endsWith('.css'))) return pattern
    return pattern.replace(/\[hash(?::\d+)?\]/, hash => `${hash}-${tag}`)
  }
}

interface BuiltFile { type: 'chunk' | 'asset', fileName: string, code?: string, isEntry?: boolean, dynamicImports?: string[] }

/**
 * Looks at the finished files of the client build and returns what is wrong with them. It reads the lists on its
 * own, not through the pattern above, so a mistake there does not hide itself.
 */
export function checkBuiltAssets(files: BuiltFile[], cssTag: string): string[] {
  const problems: string[] = []
  const names = new Set(files.map(file => baseName(file.fileName)))
  const entries = new Set(files.filter(file => file.isEntry).map(file => baseName(file.fileName)))
  let lists = 0

  for (const file of files) {
    if (file.fileName.endsWith('.css') && !file.fileName.endsWith(`-${cssTag}.css`)) problems.push(`${file.fileName}: no tag in the name`)
    const start = file.code?.includes(MAP_NAME) ? file.code.indexOf('m.f=[') : -1
    if (start < 0) continue
    lists++
    const list = JSON.parse(file.code!.slice(start + 4, file.code!.indexOf(']', start) + 1)) as string[]
    for (const dep of list.map(baseName)) {
      if (entries.has(dep) || /^entry\..*\.css$/.test(dep)) problems.push(`${file.fileName}: preloads the entry ${dep}`)
      if (!names.has(dep)) problems.push(`${file.fileName}: preloads ${dep}, which is not in the build`)
    }
  }
  // Pages are loaded on demand, so a client build without any list means that Vite writes them another way now
  if (!lists && files.some(file => file.dynamicImports?.length)) problems.push(`no ${MAP_NAME} list in the build`)
  return problems
}
