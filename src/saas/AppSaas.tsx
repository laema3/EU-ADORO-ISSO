import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { TenantProvider, useTenant } from './useTenant';
import Login from './Login';
import Signup from './Signup';

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { trialStatus, isLoading } = useTenant();
  
  if (isLoading) return <div>Loading...</div>;
  if (trialStatus === 'expired') return <Navigate to="/expired" />;
  if (!trialStatus) return <Navigate to="/login" />;
  
  return <>{children}</>;
};

export default function AppSaas() {
  return (
    <TenantProvider>
      <Router>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/admin/*" element={
            <ProtectedRoute>
              <div>Admin Dashboard (Tenant specific)</div>
            </ProtectedRoute>
          } />
          <Route path="/expired" element={<div>Trial expired. Please contact support to activate.</div>} />
        </Routes>
      </Router>
    </TenantProvider>
  );
}
