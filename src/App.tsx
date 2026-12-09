import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import Header from './components/Header.tsx';
import TelegramPopup from './components/TelegramPopup.tsx';
import WelcomeScreen from './components/WelcomeScreen.tsx';
import { SyncProvider } from './context/SyncContext.tsx';
import ChaptersPage from './pages/ChaptersPage.tsx';
import ContentsPage from './pages/ContentsPage.tsx';
import HomePage from './pages/HomePage.tsx';
import NotFoundPage from './pages/NotFoundPage.tsx';
import SavedPage from './pages/SavedPage.tsx';
import SubjectsPage from './pages/SubjectsPage.tsx';

function AppRoutes() {
  const [searchQuery, setSearchQuery] = useState('');
  const location = useLocation();

  useEffect(() => {
    if (location.pathname !== '/') {
      setSearchQuery('');
    }
  }, [location.pathname]);

  return (
    <>
      <Header searchQuery={searchQuery} setSearchQuery={setSearchQuery} />
      <Routes>
        <Route path="/" element={<HomePage searchQuery={searchQuery} setSearchQuery={setSearchQuery} />} />
        <Route path="/saved" element={<SavedPage />} />
        <Route path="/subjects" element={<SubjectsPage />} />
        <Route path="/chapter" element={<ChaptersPage />} />
        <Route path="/contents" element={<ContentsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}

export default function App() {
  const [showTelegramPopup, setShowTelegramPopup] = useState(false);

  const handleWelcomeDismiss = useCallback(() => {
    setShowTelegramPopup(true);
  }, []);

  return (
    <>
      <WelcomeScreen onDismiss={handleWelcomeDismiss} />
      {showTelegramPopup && (
        <TelegramPopup onClose={() => setShowTelegramPopup(false)} />
      )}
      <SyncProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </SyncProvider>
    </>
  );
}
