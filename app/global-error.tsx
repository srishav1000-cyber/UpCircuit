'use client';

/** Last-resort boundary for errors in the root layout itself (app/error.tsx covers everything below it). Must render its own <html>. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: '#0b0f17', color: '#e5e7eb', fontFamily: 'system-ui, sans-serif' }}>
        <main role="alert" data-testid="global-error" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
          <h1 style={{ fontSize: 18, margin: 0 }}>UpCircuit could not start</h1>
          <p style={{ fontSize: 13, color: '#9ca3af', maxWidth: 360, margin: 0 }}>Your account data is stored separately and is not affected. Reload to try again.</p>
          <button onClick={reset} style={{ background: '#2563eb', color: '#fff', border: 0, borderRadius: 6, padding: '8px 16px', fontWeight: 700, cursor: 'pointer' }}>Reload</button>
        </main>
      </body>
    </html>
  );
}
