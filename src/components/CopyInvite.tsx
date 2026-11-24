import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Link2 } from 'lucide-react'
import { copyText } from '../lib/clipboard'

export function CopyInvite({ code, includeLink = false }: { code: string; includeLink?: boolean }) {
  const [feedback, setFeedback] = useState('')
  const [manual, setManual] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const manualRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!feedback || manual !== null) return
    const timeout = window.setTimeout(() => setFeedback(''), 2500)
    return () => window.clearTimeout(timeout)
  }, [feedback, manual])
  useEffect(() => { if (manual !== null) { manualRef.current?.focus(); manualRef.current?.select() } }, [manual])
  const copy = async (link: boolean) => {
    if (busy) return
    const url = new URL(window.location.href)
    url.search = ''; url.hash = ''; url.searchParams.set('room', code)
    const text = link ? url.toString() : code
    setBusy(true)
    setManual(null)
    setFeedback('')
    const success = await copyText(text)
    setFeedback(success ? link ? 'Invite link copied!' : 'Room code copied!' : 'Copy is blocked here. Select and copy below.')
    if (!success) setManual(text)
    setBusy(false)
  }
  return <div className="invite-block">
    <div className="invite-control"><span>ROOM</span><strong>{code}</strong>
      <button type="button" onClick={() => void copy(false)} disabled={busy} aria-label="Copy room code" title="Copy room code">{feedback === 'Room code copied!' ? <Check size={16} /> : <Copy size={15} />}</button>
      {includeLink && <button type="button" onClick={() => void copy(true)} disabled={busy} aria-label="Copy invite link" title="Copy invite link"><Link2 size={16} /></button>}
    </div>
    <div className={`invite-feedback ${manual !== null ? 'needs-manual-copy' : ''}`} role="status" aria-live="polite">
      {feedback && <span>{feedback}</span>}
      {manual !== null && <input ref={manualRef} aria-label="Select invitation to copy" readOnly value={manual} onFocus={(event) => event.target.select()} />}
    </div>
  </div>
}
