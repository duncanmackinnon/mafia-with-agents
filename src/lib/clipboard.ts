/** Preserve a usable copy action when embedded browsers deny the Clipboard API. */
function copyWithSelection(text: string): boolean {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const selection = document.getSelection()
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : []
  const input = document.createElement('textarea')
  input.value = text
  input.setAttribute('readonly', '')
  input.setAttribute('aria-hidden', 'true')
  input.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;'
  const parent = focused?.closest('dialog[open]') ?? document.body
  parent.appendChild(input)
  try {
    input.focus({ preventScroll: true })
    input.select()
    input.setSelectionRange(0, text.length)
    return typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    return false
  } finally {
    input.remove()
    focused?.focus({ preventScroll: true })
    if (selection) {
      selection.removeAllRanges()
      ranges.forEach((range) => selection.addRange(range))
    }
  }
}

let pendingClipboardWrite: Promise<boolean> | undefined

export async function copyText(text: string): Promise<boolean> {
  // Native writes cannot be cancelled. A timed-out permission prompt must settle
  // before either invitation control is allowed to launch another clipboard write.
  if (pendingClipboardWrite) return false
  // Synchronous selection keeps the click's user activation in restricted webviews.
  const selectionCopied = copyWithSelection(text)
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    if (!navigator.clipboard?.writeText) return selectionCopied
    const write = navigator.clipboard.writeText(text).then(() => true, () => selectionCopied)
    pendingClipboardWrite = write
    void write.then(() => { if (pendingClipboardWrite === write) pendingClipboardWrite = undefined })
    return await Promise.race([
      write,
      new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(selectionCopied), 2000) }),
    ])
  } catch {
    return selectionCopied
  } finally {
    clearTimeout(timeout)
  }
}
