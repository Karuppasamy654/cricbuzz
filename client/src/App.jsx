import { useEffect, useState } from 'react';

export default function App() {
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
      .then((data) => setStatus(data.status || 'ok'))
      .catch(() => setStatus('offline'));
  }, []);

  return (
    <main className="app-shell">
      <h1>Krikbuzz Live</h1>
      <p>Phase 1 scaffold ready. API health: <strong>{status}</strong></p>
    </main>
  );
}
