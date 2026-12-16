import React, { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import "./i18n";
import SiteBackground from './components/SiteBackground';
import Header from "./components/Header";
import Footer from "./components/Footer";
import SuspendedBanner from "./components/SuspendedBanner";
import TermsBanner from "./components/TermsBanner";
import ErrorBoundary from "./components/ErrorBoundary";
import Home from "./pages/Home";
import { AuthProvider } from "./context/AuthContext";
import { PolicyProvider } from "./context/PolicyContext";
import ProtectedRoute from "./components/ProtectedRoute";
import RouteFocus from "./components/RouteFocus";
import SkipLink from "./components/SkipLink";

// Each page is its own file, fetched when it is first opened, so a visitor to the
// home page does not download the administrator screens. Home stays in the main file.
const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const Auctions = lazy(() => import("./pages/Auctions"));
const AuctionDetail = lazy(() => import("./pages/AuctionDetail"));
const CreateAuction = lazy(() => import("./pages/CreateAuction"));
const Admin = lazy(() => import("./pages/Admin"));
const Account = lazy(() => import("./pages/Account"));
const Watchlist = lazy(() => import("./pages/Watchlist"));
const MyActivity = lazy(() => import("./pages/MyActivity"));
const TicketDetail = lazy(() => import("./pages/TicketDetail"));
const AdminTicketDetail = lazy(() => import("./pages/AdminTicketDetail"));
const ContactSupport = lazy(() => import("./pages/ContactSupport"));
const Contact = lazy(() => import("./pages/Contact"));
const Billing = lazy(() => import("./pages/Billing"));
const Deals = lazy(() => import("./pages/Deals"));
const DealRoom = lazy(() => import("./pages/DealRoom"));
const Verification = lazy(() => import("./pages/Verification"));
const Dealer = lazy(() => import("./pages/Dealer"));
const HowItWorks = lazy(() => import("./pages/HowItWorks"));
const Terms = lazy(() => import("./pages/legal/Terms"));
const Privacy = lazy(() => import("./pages/legal/Privacy"));
const AccessibilityStatement = lazy(() => import("./pages/legal/AccessibilityStatement"));

/** Shown in the page area for the moment a page's file is on its way. */
function PageLoading() {
  return (
    <div role="status" className="min-h-[40vh] flex items-center justify-center">
      <span aria-hidden="true" className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

/**
 * Root application component. Sets up the React Router tree, wraps the app in
 * the AuthProvider for authentication state, and renders the shared shell
 * (Header, Footer, scroll backdrop). Declares every client route, including
 * public pages and ProtectedRoute-guarded pages (some restricted by role), and
 * redirects unknown paths back to the home page.
 */
function App() {
  return (
    <BrowserRouter>
            <AuthProvider>
        <PolicyProvider>
        <div className="relative isolate min-h-screen w-full max-w-full overflow-x-hidden flex flex-col text-slate-100 min-w-0">
          <SiteBackground />
          <SkipLink />
          <RouteFocus />
          <Header />
          <SuspendedBanner />
          <TermsBanner />
          <main id="main" tabIndex={-1} className="flex-1 w-full max-w-full min-w-0 overflow-x-hidden focus:outline-none">
            <ErrorBoundary>
            <Suspense fallback={<PageLoading />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/auctions" element={<Auctions />} />
              <Route path="/auctions/new" element={<ProtectedRoute><CreateAuction /></ProtectedRoute>} />
              <Route path="/auctions/:id" element={<AuctionDetail />} />
              <Route path="/dealers/:id" element={<Dealer />} />
              <Route path="/how-it-works" element={<HowItWorks />} />
              <Route path="/contact" element={<Contact />} />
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
            </Suspense>
            </ErrorBoundary>
          </main>
                    <Footer />
        </div>
        </PolicyProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
