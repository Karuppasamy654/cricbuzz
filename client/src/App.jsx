import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AuthView from './components/AuthView.jsx';
import MatchCentrePage from './pages/MatchCentrePage.jsx';

export default function App() {
  // Default to the signature night-stadium dark theme (user can toggle to daytime light mode).
  const [theme, setTheme] = useState('dark');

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
