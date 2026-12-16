import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import TwoFactorSetupNotice from '../pages/TwoFactorSetupNotice';

/**
 * Route guard that gates access based on authentication and (optionally) role. Waits for
 * the session restore to finish (otherwise a hard refresh of a protected page would
 * bounce a logged-in user to /login), then redirects unauthenticated users to /login and
 * authenticated users lacking an allowed role to the home page; otherwise renders the
 * wrapped children. An administrator who has not turned on two-step sign-in yet gets a
 * notice in place of an administrator-only page: the server would refuse everything
 * that page asks for.
 *
 * @param {Object} props
 * @param {React.ReactNode} props.children - Protected content to render when access is granted.
 * @param {string[]} [props.roles] - Allowed user roles; if provided, the user's role must be included.
 */
export default function ProtectedRoute({ children, roles }) {
  const { t } = useTranslation();
  const { user, authLoading } = useAuth();
  const location = useLocation();
  if (authLoading) {
    return (
      <div role="status" className="min-h-[40vh] flex items-center justify-center">
        <span aria-hidden="true" className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
        <span className="sr-only">{t('common.loading')}</span>
      </div>
    );
  }
  // Sign-in sends the visitor back to the page they asked for.
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  if (Array.isArray(roles) && roles.length && !roles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }
  if (user.role === 'admin' && user.twoFactorRequired && Array.isArray(roles) && roles.includes('admin') && !roles.includes('user')) {
    return <TwoFactorSetupNotice />;
  }
  return children;
}

