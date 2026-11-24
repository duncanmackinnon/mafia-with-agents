import { Component, type ErrorInfo, type ReactNode } from 'react'

export class AppBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Mafia interface failed', error, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: '#11100e',
          color: '#f4ecdf',
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: '420px',
            padding: '28px',
            background: '#171613',
            border: '1px solid rgba(255,255,255,0.12)',
          }}
        >
          <p style={{ margin: 0, fontSize: '10px', letterSpacing: '0.16em', textTransform: 'uppercase', color: '#9c958b' }}>
            Something went sideways
          </p>
          <h1 style={{ margin: '10px 0', fontFamily: 'Georgia, serif', fontSize: '24px', fontWeight: 400 }}>
            A brief intermission.
          </h1>
          <p style={{ margin: '0 0 20px', color: '#bcb5aa', fontSize: '14px', lineHeight: 1.5 }}>
            The table could not be rendered cleanly. Reload to start a fresh game.
          </p>
          <button
            type="button"
            className="primary-action"
            onClick={() => window.location.reload()}
          >
            Reload game
          </button>
        </div>
      </main>
    )
  }
}
