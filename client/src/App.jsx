import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AuthView from './components/AuthView.jsx';
import MatchCentrePage from './pages/MatchCentrePage.jsx';

export default function App() {
  // Keep theme in memory (defaulting to OS preference) per localStorage policy.
  const [theme, setTheme] = useState(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  return (
    <Routes>
      <Route path="/" element={<MatchCentrePage theme={theme} onToggleTheme={toggleTheme} />} />
      <Route
        path="/match/:matchId"
        element={<MatchCentrePage theme={theme} onToggleTheme={toggleTheme} />}
      />
      <Route path="/login" element={<AuthView mode="login" />} />
      <Route path="/signup" element={<AuthView mode="signup" />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
