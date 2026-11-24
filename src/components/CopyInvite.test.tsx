// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CopyInvite } from './CopyInvite'
import { copyText } from '../lib/clipboard'

afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(document, 'execCommand'); Reflect.deleteProperty(navigator, 'clipboard'); vi.useRealTimers() })

function selectionCopy(result: boolean) {
  const spy = vi.fn(() => result)
  Object.defineProperty(document, 'execCommand', { configurable: true, value: spy })
  return spy
}

function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
}

describe('invitation copying', () => {
  it('copies the raw room code during the click and restores focus', async () => {
    const copy = selectionCopy(true)
    const write = vi.fn().mockResolvedValue(undefined)
    clipboard(write)
    let copied = ''
    copy.mockImplementation(() => { copied = (document.activeElement as HTMLTextAreaElement).value; return true })
    render(<CopyInvite code="ALIBI7" includeLink />)
    const button = screen.getByRole('button', { name: 'Copy room code' })
    button.focus()
    fireEvent.click(button)
    await screen.findByText('Room code copied!')
    expect(copied).toBe('ALIBI7')
    expect(write).toHaveBeenCalledWith('ALIBI7')
    expect(copy).toHaveBeenCalledWith('copy')
    expect(document.activeElement).toBe(button)
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('uses the Clipboard API when selection copying is unavailable', async () => {
    selectionCopy(false)
    const write = vi.fn().mockResolvedValue(undefined)
    clipboard(write)
    render(<CopyInvite code="ALIBI7" />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy room code' }))
    await screen.findByText('Room code copied!')
    expect(write).toHaveBeenCalledWith('ALIBI7')
  })

  it('copies a clean shareable URL through the separate link action', async () => {
    selectionCopy(false)
    const write = vi.fn().mockResolvedValue(undefined)
    clipboard(write)
    window.history.replaceState(null, '', '/?unrelated=discard#private')
    render(<CopyInvite code="ALIBI7" includeLink />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await screen.findByText('Invite link copied!')
    expect(write).toHaveBeenCalledWith(`${window.location.origin}/?room=ALIBI7`)
    window.history.replaceState(null, '', '/')
  })

  it('shows selected text for manual copying when both methods are denied', async () => {
    selectionCopy(false)
    clipboard(vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')))
    render(<CopyInvite code="ALIBI7" />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy room code' }))
    const field = await screen.findByRole('textbox', { name: 'Select invitation to copy' }) as HTMLInputElement
    expect(field.value).toBe('ALIBI7')
    expect(field.selectionEnd! - field.selectionStart!).toBe(6)
    expect(document.activeElement).toBe(field)
    expect(screen.queryByText('Room code copied!')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Copy is blocked')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Copy room code' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('does not leave the control hanging on an unresolved clipboard permission', async () => {
    vi.useFakeTimers()
    selectionCopy(false)
    let finish!: () => void
    clipboard(() => new Promise<void>((resolve) => { finish = resolve }))
    const attempt = copyText('ALIBI7')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(attempt).resolves.toBe(false)
    finish()
    await vi.advanceTimersByTimeAsync(0)
  })

  it('prevents a delayed older write from competing with a newer copy after timeout', async () => {
    vi.useFakeTimers()
    const selection = selectionCopy(true)
    let contents = '', finish!: () => void
    const write = vi.fn((text: string) => { contents = text; return Promise.resolve() })
      .mockImplementationOnce((text: string) => new Promise<void>((resolve) => { finish = () => { contents = text; resolve() } }))
    clipboard(write)
    const first = copyText('ALIBI7')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(first).resolves.toBe(true)
    await expect(copyText('https://mafia.example/?room=ALIBI7')).resolves.toBe(false)
    expect(selection).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    await expect(copyText('https://mafia.example/?room=ALIBI7')).resolves.toBe(true)
    expect(contents).toBe('https://mafia.example/?room=ALIBI7')
  })

  it('shares the pending-write guard across controls and releases it after rejection', async () => {
    const selection = selectionCopy(false)
    let deny!: (error: Error) => void
    const write = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { deny = reject })).mockResolvedValue(undefined)
    clipboard(write)
    const first = copyText('FIRST1')
    await expect(copyText('SECOND2')).resolves.toBe(false)
    expect(selection).toHaveBeenCalledTimes(1)
    deny(new Error('Permission denied'))
    await expect(first).resolves.toBe(false)
    await expect(copyText('SECOND2')).resolves.toBe(true)
    expect(write).toHaveBeenCalledTimes(2)
  })
})
