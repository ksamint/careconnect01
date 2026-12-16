// Static checks the developer tools would otherwise catch late: every page has
// its four files, JSON parses, WXML handlers exist in the page's TS, no JS.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const root = new URL("../miniprogram/", import.meta.url).pathname
const problems: string[] = []
const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8")) as { pages: string[] }

for (const page of app.pages) {
  for (const ext of [".ts", ".wxml", ".json", ".wxss"]) if (!existsSync(join(root, page + ext))) problems.push(`${page}${ext} missing`)
  if (!existsSync(join(root, page + ".ts"))) continue
  JSON.parse(readFileSync(join(root, page + ".json"), "utf8"))
  const ts = readFileSync(join(root, page + ".ts"), "utf8")
  const dir = join(root, page, "..")
  const wxml = readdirSync(dir).filter(f => f.endsWith(".wxml")).map(f => readFileSync(join(dir, f), "utf8")).join("\n")
  for (const m of wxml.matchAll(/bind(?:tap|input|change)="(\w+)"/g)) {
    const handler = m[1]!
    if (!new RegExp(`^\\s+(async )?${handler}\\(`, "m").test(ts)) problems.push(`${page}: handler ${handler} not defined`)
  }
  if (/open-type="share"/.test(wxml) && !/onShareAppMessage\(/.test(ts)) problems.push(`${page}: share button without onShareAppMessage`)
}

const walk = (d: string): string[] => readdirSync(d).flatMap(f => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]))
for (const f of walk(root)) if (f.endsWith(".js")) problems.push(`${f}: JavaScript file (TypeScript only)`)
for (const f of ["app.ts", "app.json", "app.wxss", "sitemap.json"]) if (!existsSync(join(root, f))) problems.push(`${f} missing`)

if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`pages ok: ${app.pages.length} pages, TypeScript only`)
