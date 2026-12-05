import React from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import "./i18n";
import Header from "./components/Header";
import Footer from "./components/Footer";
import SuspendedBanner from "./components/SuspendedBanner";
import Home from "./pages/Home";
import Login from "./pages/Login";
import Register from "./pages/Register";
import VerifyEmail from "./pages/VerifyEmail";
import ResetPassword from "./pages/ResetPassword";
import { AuthProvider } from "./context/AuthContext";
import { PolicyProvider } from "./context/PolicyContext";
import Auctions from "./pages/Auctions";
import AuctionDetail from "./pages/AuctionDetail";
import CreateAuction from "./pages/CreateAuction";
import ProtectedRoute from "./components/ProtectedRoute";
import Admin from "./pages/Admin";
import Account from "./pages/Account";
import Watchlist from "./pages/Watchlist";
import MyActivity from "./pages/MyActivity";
import TicketDetail from "./pages/TicketDetail";
import AdminTicketDetail from "./pages/AdminTicketDetail";
import ContactSupport from "./pages/ContactSupport";
import Billing from "./pages/Billing";
import Deals from "./pages/Deals";
import DealRoom from "./pages/DealRoom";
import Verification from "./pages/Verification";
import Dealer from "./pages/Dealer";
import HowItWorks from "./pages/HowItWorks";
import Terms from "./pages/legal/Terms";
import Privacy from "./pages/legal/Privacy";
import AccessibilityStatement from "./pages/legal/AccessibilityStatement";
import RouteFocus from "./components/RouteFocus";
import SkipLink from "./components/SkipLink";

/**
 * Root application component. Sets up the React Router tree, wraps the app in
 * the AuthProvider for authentication state, and renders the shared shell
 * (Header, Footer, scroll backdrop). Declares every client route, including
 * public pages and ProtectedRoute-guarded pages (some restricted by role), and
 * redirects unknown paths back to the home page.
 */
function App() {
  return (
    <BrowserRouter
      future={{
        v7_startTransition: true,
        v7_relativeSplatPath: true,
      }}
    >
            <AuthProvider>
        <PolicyProvider>
        <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-slate-950 text-slate-100 min-w-0">
          <SkipLink />
          <RouteFocus />
          <Header />
          <SuspendedBanner />
          <main id="main" tabIndex={-1} className="flex-1 w-full max-w-full min-w-0 overflow-x-hidden focus:outline-none">
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/auctions" element={<Auctions />} />
              <Route path="/auctions/new" element={<ProtectedRoute><CreateAuction /></ProtectedRoute>} />
              <Route path="/auctions/:id" element={<AuctionDetail />} />
              <Route path="/dealers/:id" element={<Dealer />} />
              <Route path="/how-it-works" element={<HowItWorks />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/accessibility" element={<AccessibilityStatement />} />
              <Route
                path="/admin"
                element={(
                  <ProtectedRoute roles={['admin']}>
                    <Admin />
                  </ProtectedRoute>
                )}
              />
              <Route path="/account" element={<ProtectedRoute><Account /></ProtectedRoute>} />
              <Route path="/account/tickets/:id" element={<ProtectedRoute><TicketDetail /></ProtectedRoute>} />
              <Route
                path="/admin/tickets/:id"
                element={(
                  <ProtectedRoute roles={['admin']}>
                    <AdminTicketDetail />
                  </ProtectedRoute>
                )}
              />
              <Route path="/watchlist" element={<ProtectedRoute><Watchlist /></ProtectedRoute>} />
              <Route path="/my-activity" element={<ProtectedRoute><MyActivity /></ProtectedRoute>} />
              <Route path="/billing" element={<ProtectedRoute><Billing /></ProtectedRoute>} />
              <Route path="/deals" element={<ProtectedRoute><Deals /></ProtectedRoute>} />
              <Route path="/deals/:id" element={<ProtectedRoute><DealRoom /></ProtectedRoute>} />
              <Route path="/verification" element={<ProtectedRoute><Verification /></ProtectedRoute>} />
              <Route path="/contact-support" element={<ProtectedRoute><ContactSupport /></ProtectedRoute>} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
                    <Footer />
        </div>
        </PolicyProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
