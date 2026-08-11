import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const documentTemplate = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

describe('responsive UI contract', () => {
  it('opts into device-width and safe-area viewport behavior', () => {
    expect(documentTemplate).toContain('width=device-width')
    expect(documentTemplate).toContain('viewport-fit=cover')
    expect(styles).toContain('100dvh')
    expect(styles).toContain('safe-area-inset-top')
    expect(styles).toContain('safe-area-inset-bottom')
  })

  it('provides phone, small-phone, and landscape adaptations', () => {
    expect(styles).toContain('@media (max-width: 760px)')
    expect(styles).toContain('@media (max-width: 500px)')
    expect(styles).toContain('@media (max-height: 600px) and (orientation: landscape)')
    expect(styles).toMatch(/\.game-layout\s*\{\s*display:\s*block;/)
    expect(styles).toContain('min-height: clamp(520px, 78dvh, 620px)')
  })

  it('keeps mobile controls touch-sized and overlays keyboard-safe', () => {
    expect(styles).toContain('grid-template-columns: 44px minmax(0,1fr) 44px')
    expect(styles).toContain('min-width: 44px')
    expect(styles).toContain('min-height: 44px')
    expect(styles).toContain('max-height: calc(100dvh - var(--safe-top) - var(--safe-bottom) - 16px)')
  })

  it('keeps the shared discussion timer central in twelve-player mobile games', () => {
    expect(styles).toContain('.player-count-12 .table-center:not(.is-discussion-clock)')
    expect(styles).toContain('.player-count-12 .table-center.is-discussion-clock')
    expect(styles).toContain('grid-column: 1 / -1')
    expect(styles).toContain('grid-row: 4')
  })
})
