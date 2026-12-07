import React, { Suspense, lazy } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { AppProvider } from './contexts/AppContext';
import AppShell from './components/AppShell';
import AuthModal from './components/AuthModal';
import Footer from './components/Footer';
import UpdateNotice from './components/UpdateNotice';
import { isFollowUp } from './company';
import './styles/App.css';

// Money Follow Up has its own pages and loads only when that portal is open,
// so the billing app is unchanged for MRM and Kangabeats.
const FollowUpApp = lazy(() => import('./components/followup/FollowUpApp'));

const Loading = () => (
  <div className="loading-container">
    <div className="spinner"></div>
    <p>Loading...</p>
  </div>
);

function AppContent() {
  const { isAuthenticated, isLoading } = useAuth();

  // Show loading spinner while checking auth
  if (isLoading) return <Loading />;

  // Show auth modal if not authenticated
  if (!isAuthenticated) {
    return (
      <>
        <AuthModal />
        <Footer variant="floating" />
      </>
    );
  }

  if (isFollowUp) {
    return (
      <Suspense fallback={<Loading />}>
        <FollowUpApp />
      </Suspense>
    );
  }

  // Only load AppProvider after authentication
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}

function App() {
  return (
    <AuthProvider>
      <AppContent />
      {/* "New update available - Reload", on every screen (utils/appUpdate.js). */}
      <UpdateNotice />
    </AuthProvider>
  );
}

export default App;
