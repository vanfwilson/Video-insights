import { Switch, Route, Redirect, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import RoleBasedLayout, { canAccessRoute, getDefaultRoute } from "@/components/RoleBasedLayout";
import { ProcessingProvider } from "@/components/ProcessingOverlay";
import { CutProgressProvider } from "@/components/CutProgressToast";

import NotFound from "@/pages/not-found";
import VideoList from "@/pages/VideoList";
import Upload from "@/pages/Upload";
import VideoEditor from "@/pages/VideoEditor";
import Admin from "@/pages/Admin";
import CloudStorage from "@/pages/CloudStorage";
import VideoIngestProgress from "@/pages/VideoIngestProgress";
import WorkbookDashboard from "@/pages/WorkbookDashboard";
import WorkbookCoreValue from "@/pages/WorkbookCoreValue";
import WorkbookSWOT from "@/pages/WorkbookSWOT";
import WorkbookRootCause from "@/pages/WorkbookRootCause";
import WorkbookTimeAudit from "@/pages/WorkbookTimeAudit";
import WorkbookActionPlan from "@/pages/WorkbookActionPlan";
import LocalBusinessResearch from "@/pages/LocalBusinessResearch";
import LocalBusinessDetail from "@/pages/LocalBusinessDetail";
import SwotAnalysisPage from "@/pages/SwotAnalysisPage";
import SemanticSearch from "@/pages/SemanticSearch";
import ClipReview from "@/pages/ClipReview";
import VideoWorkflow from "@/pages/VideoWorkflow";
import Profile from "@/pages/Profile";
import CaptionsPage from "@/pages/CaptionsPage";

type UserRole = "superadmin" | "admin" | "creative" | "search" | "pickone" | undefined;

function LoginPage() {
  const { login, register, error } = useAuth();
  const [isRegistering, setIsRegistering] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    email: "",
    password: "",
    firstName: "",
    lastName: "",
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setResetMessage(null);

    if (isResettingPassword) {
      try {
        const response = await fetch("/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: formData.email,
            newPassword: formData.password,
          }),
        });
        const data = await response.json();
        if (response.ok) {
          setResetMessage("Password reset successfully! Please sign in.");
          setFormData({ ...formData, password: "" });
          // Return to login screen after brief delay
          setTimeout(() => {
            setIsResettingPassword(false);
            setResetMessage(null);
          }, 1500);
        } else {
          setResetMessage(data.message || "Reset failed");
        }
      } catch {
        setResetMessage("Network error. Please try again.");
      }
      setIsSubmitting(false);
      return;
    }

    let success = false;
    if (isRegistering) {
      success = await register({
        email: formData.email,
        password: formData.password,
        firstName: formData.firstName || undefined,
        lastName: formData.lastName || undefined,
      });
    } else {
      success = await login({
        email: formData.email,
        password: formData.password,
      });
    }

    setIsSubmitting(false);

    // Reload page after successful login to ensure fresh state
    if (success) {
      window.location.reload();
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="bg-white p-8 rounded-3xl shadow-xl max-w-md w-full border border-slate-100">
        <div className="text-center mb-6">
          <div className="w-16 h-16 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mx-auto mb-6">
            <svg className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="23 7 16 12 23 17 23 7"/>
              <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
            </svg>
          </div>
          <h1 className="text-3xl font-bold font-display text-slate-900 mb-2">Video Studio AI</h1>
          <p className="text-slate-500 leading-relaxed">
            {isResettingPassword
              ? "Reset your password"
              : isRegistering
              ? "Create an account to get started"
              : "Sign in to your account"}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isRegistering && !isResettingPassword && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  First Name
                </label>
                <input
                  type="text"
                  value={formData.firstName}
                  onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                  className="w-full px-4 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
                  placeholder="John"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Last Name
                </label>
                <input
                  type="text"
                  value={formData.lastName}
                  onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                  className="w-full px-4 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
                  placeholder="Doe"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Email
            </label>
            <input
              type="email"
              required
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              className="w-full px-4 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {isResettingPassword ? "New Password" : "Password"}
            </label>
            <input
              type="password"
              required
              value={formData.password}
              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              className="w-full px-4 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
              placeholder="••••••••"
            />
          </div>

          {(error || resetMessage) && (
            <div className={`p-3 border rounded-lg text-sm ${
              resetMessage && !error
                ? "bg-green-50 border-green-200 text-green-700"
                : "bg-red-50 border-red-200 text-red-700"
            }`}>
              {error || resetMessage}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 px-4 bg-primary text-white rounded-lg font-medium hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
          >
            {isSubmitting ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : isResettingPassword ? (
              "Reset Password"
            ) : isRegistering ? (
              "Create Account"
            ) : (
              "Sign In"
            )}
          </button>
        </form>

        <div className="mt-6 text-center space-y-2">
          {!isResettingPassword && (
            <button
              onClick={() => {
                setIsResettingPassword(true);
                setResetMessage(null);
              }}
              className="text-sm text-slate-500 hover:text-slate-700 hover:underline block w-full"
            >
              Forgot password?
            </button>
          )}
          <button
            onClick={() => {
              setIsRegistering(!isRegistering);
              setIsResettingPassword(false);
              setResetMessage(null);
            }}
            className="text-sm text-primary hover:underline"
          >
            {isResettingPassword
              ? "Back to sign in"
              : isRegistering
              ? "Already have an account? Sign in"
              : "Need an account? Register"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RouteGuard({
  component: Component,
  path
}: {
  component: React.ComponentType;
  path: string;
}) {
  const { user } = useAuth();
  const userRole = user?.role as UserRole;

  if (!canAccessRoute(userRole, path)) {
    const defaultRoute = getDefaultRoute(userRole);
    return <Redirect to={defaultRoute} />;
  }

  return <Component />;
}

function Router() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();

  if (isLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-slate-50">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  const isPickoneUser = user.role === "pickone";
  const userRole = user?.role as UserRole;

  if (isPickoneUser) {
    return (
      <Switch>
        <Route path="/" component={WorkbookDashboard} />
        <Route path="/workbook" component={WorkbookDashboard} />
        <Route path="/workbook/core-value" component={WorkbookCoreValue} />
        <Route path="/workbook/swot" component={WorkbookSWOT} />
        <Route path="/workbook/root-cause" component={WorkbookRootCause} />
        <Route path="/workbook/time-audit" component={WorkbookTimeAudit} />
        <Route path="/workbook/action-plan" component={WorkbookActionPlan} />
        <Route path="/cloud-storage" component={CloudStorage} />
        <Route component={NotFound} />
      </Switch>
    );
  }

  if (location === "/" && userRole === "search") {
    return <Redirect to="/search" />;
  }

  return (
    <RoleBasedLayout>
      <Switch>
        <Route path="/">
          <RouteGuard component={VideoList} path="/" />
        </Route>
        <Route path="/upload">
          <RouteGuard component={Upload} path="/upload" />
        </Route>
        <Route path="/cloud-storage">
          <RouteGuard component={CloudStorage} path="/cloud-storage" />
        </Route>
        <Route path="/import-progress">
          <RouteGuard component={VideoIngestProgress} path="/import-progress" />
        </Route>
        <Route path="/search">
          <RouteGuard component={SemanticSearch} path="/search" />
        </Route>
        <Route path="/leads">
          <RouteGuard component={LocalBusinessResearch} path="/leads" />
        </Route>
        <Route path="/leads/list">
          <RouteGuard component={LocalBusinessResearch} path="/leads/list" />
        </Route>
        <Route path="/leads/view/:id">
          {() => <RouteGuard component={LocalBusinessResearch} path="/leads/view/:id" />}
        </Route>
        <Route path="/local-business/:clientId/:businessId">
          {() => <RouteGuard component={LocalBusinessDetail} path="/local-business/:clientId/:businessId" />}
        </Route>
        <Route path="/swot">
          <RouteGuard component={SwotAnalysisPage} path="/swot" />
        </Route>
        <Route path="/videos/:id">
          {() => <RouteGuard component={() => <VideoEditor />} path="/videos/:id" />}
        </Route>
        <Route path="/admin">
          <RouteGuard component={Admin} path="/admin" />
        </Route>
        <Route path="/admin/workflow">
          <RouteGuard component={VideoWorkflow} path="/admin/workflow" />
        </Route>
        <Route path="/videos/:id/clips">
          {() => <RouteGuard component={ClipReview} path="/videos/:id/clips" />}
        </Route>
        <Route path="/videos/:id/captions">
          {() => <RouteGuard component={CaptionsPage} path="/videos/:id/captions" />}
        </Route>
        <Route path="/profile">
          <RouteGuard component={Profile} path="/profile" />
        </Route>
        <Route component={NotFound} />
      </Switch>
    </RoleBasedLayout>
  );
}

function ComingSoonPage() {
  return (
    <div className="flex items-center justify-center h-full p-8">
      <div className="text-center">
        <h2 className="text-2xl font-bold text-slate-900 mb-2">Coming Soon</h2>
        <p className="text-slate-500">This feature is being restored. Check back shortly.</p>
      </div>
    </div>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ProcessingProvider>
          <CutProgressProvider>
            <Toaster />
            <Router />
          </CutProgressProvider>
        </ProcessingProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
