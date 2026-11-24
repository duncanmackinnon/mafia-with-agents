import { Component, type ErrorInfo, type ReactNode } from 'react'

/** Keep the guest session intact so reloading can recover the reserved seat. */
export class AppBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Mafia interface failed', error, info.componentStack)
  }
  render() {
    if (!this.state.failed) return this.props.children
    return <main className="recovery-screen">
      <div className="recovery-card" role="alert">
        <span className="tiny-label">LET’S GET YOU BACK</span>
        <h1>A brief intermission.</h1>
        <p>The table couldn’t be displayed. Reload to reconnect with your player session.</p>
        <button type="button" className="button button-coral" onClick={() => window.location.reload()}>Reload the table</button>
      </div>
    </main>
  }
}
