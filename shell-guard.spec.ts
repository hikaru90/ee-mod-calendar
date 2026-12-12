import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every page of this module titles itself "<Page> · <Section> · eigenEnterprise" through docTitle
 * (plan/phase-module-releases.md §9), as the core's shell guard checked while the module lived in the
 * core (src/routes/shell-guard.spec.ts there).
 */
const routesDir = path.join(import.meta.dirname, 'routes')

function pageRoutes(dir: string, rel = ''): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name)
    if (statSync(abs).isDirectory()) out.push(...pageRoutes(abs, rel ? `${rel}/${name}` : name))
    else if (name === '+page.svelte') out.push(rel)
  }
  return out
}

describe('page titles (shell guard)', () => {
  const routes = existsSync(routesDir) ? pageRoutes(routesDir) : []

  it('finds the pages (the walk itself works)', () => {
    expect(routes).toEqual(expect.arrayContaining(['m/calendar', 'm/calendar/booking', 'book/[slug]']))
  })

  it('every page titles itself through docTitle', () => {
    const untitled = routes.filter((r) => !/<title>\{docTitle\(/.test(readFileSync(path.join(routesDir, r, '+page.svelte'), 'utf8')))
    expect(untitled).toEqual([])
  })
})
