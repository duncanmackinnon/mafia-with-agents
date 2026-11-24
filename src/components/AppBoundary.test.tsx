// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppBoundary } from './AppBoundary'

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks() })
it('offers recovery after a render failure and preserves the reserved room', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  sessionStorage.setItem('mafia.room', 'ALIBI7')
  function Broken(): never { throw new Error('Render failed') }
  render(<AppBoundary><Broken /></AppBoundary>)
  expect(screen.getByRole('alert').textContent).toContain('A brief intermission')
  expect(screen.getByRole('button', { name: 'Reload the table' })).toBeTruthy()
  expect(sessionStorage.getItem('mafia.room')).toBe('ALIBI7')
})
