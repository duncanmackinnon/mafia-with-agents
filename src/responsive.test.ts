import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('viewport document contract', () => {
  it('allows device-width reflow and safe-area layout without disabling zoom', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
    const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i)?.[1]
    expect(viewport).toContain('width=device-width')
    expect(viewport).toContain('viewport-fit=cover')
    expect(viewport).not.toMatch(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:[,\s]|$)/)
  })

  it('never collapses or vertically clips the results table in flex column layouts', () => {
    const css = readFileSync(new URL('./styles/cinematic.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.cinema-table\.results-table\s*\{[^}]*flex:\s*0 0 auto;/)
    expect(css).toMatch(/\.cinema-table\.results-table\s*\{[^}]*overflow:\s*visible;/)
    expect(css).not.toMatch(/\.cinema-table\.results-table\s*\{[^}]*flex:\s*0\s*;/)
  })
})
