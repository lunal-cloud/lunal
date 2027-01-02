import { AuthenticateWithRedirectCallback, useAuth } from '@clerk/react'
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import AppShell from '@/components/layout/AppShell'
import { FROM_STUDENTS } from '@/components/billing/StudentDialog'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import ReturnToApp from '@/components/auth/ReturnToApp'
import AppLoader from '@/components/shared/AppLoader'
import RootRedirect from '@/components/shared/RootRedirect'
import AuthPage from '@/pages/AuthPage'
import CliLoginPage from '@/pages/CliLoginPage'
import DashboardPage from '@/pages/DashboardPage'
import EnvironmentPage from '@/pages/EnvironmentPage'
import EnvironmentsPage from '@/pages/EnvironmentsPage'
import GithubCallbackPage from '@/pages/GithubCallbackPage'
import SlackCallbackPage from '@/pages/SlackCallbackPage'
import SlackLinkPage from '@/pages/SlackLinkPage'
import NewTaskPage from '@/pages/NewTaskPage'
import AccountSettings from '@/pages/settings/AccountSettings'
import AgentsSettings from '@/pages/settings/AgentsSettings'
import AppearanceSettings from '@/pages/settings/AppearanceSettings'
import KeyboardSettings from '@/pages/settings/KeyboardSettings'
import GeneralSettings from '@/pages/settings/GeneralSettings'
import IntegrationsSettings from '@/pages/settings/IntegrationsSettings'
import PlanSettings from '@/pages/settings/PlanSettings'
import GithubSettingsPage from '@/components/settings/GithubSettings'
import SlackSettingsPage from '@/components/settings/SlackSettings'
import SandboxesSettings from '@/pages/settings/SandboxesSettings'
import OnboardingPage from '@/pages/OnboardingPage'
import TaskPage from '@/pages/TaskPage'

/** The old Connections page's links land on the settings page that took its place. */
function OldConnections() {
  const [params] = useSearchParams()
  return <Navigate to={params.get('tab') === 'sandboxes' ? '/settings/sandboxes' : '/settings/agents'} replace />
}

/** The website's student page links here: the app with its student dialog up, through sign-in when needed. */
function Students() {
  const { isLoaded, isSignedIn } = useAuth()
  if (!isLoaded) return <AppLoader />
  if (isSignedIn) return <Navigate to="/tasks/new" replace state={FROM_STUDENTS} />
  return <Navigate to={`/auth?mode=signup&redirect_url=${encodeURIComponent(`${window.location.origin}/students`)}`} replace />
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/auth" element={<AuthPage />} />
      <Route
        path="/sso-callback"
        element={
          // Google sign-ups (new accounts) take the sign-up branch.
          <AuthenticateWithRedirectCallback signInFallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard" />
        }
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      <Route path="/students" element={<Students />} />
      {/* The old setup page's links. */}
      <Route path="/setup" element={<Navigate to="/onboarding" replace />} />
      <Route
        path="/github/callback"
        element={
          <ReturnToApp>
            <ProtectedRoute skipOnboarding>
              <GithubCallbackPage />
            </ProtectedRoute>
          </ReturnToApp>
        }
      />
      <Route
        path="/slack/callback"
        element={
          <ProtectedRoute skipOnboarding>
            <SlackCallbackPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/cli"
        element={
          <ProtectedRoute skipOnboarding>
            <CliLoginPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/slack/link"
        element={
          <ProtectedRoute skipOnboarding>
            <SlackLinkPage />
          </ProtectedRoute>
        }
      />
      <Route
        element={
          <ProtectedRoute>
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/tasks/new" element={<NewTaskPage />} />
        <Route path="/tasks/:taskId" element={<TaskPage />} />
        <Route path="/environments" element={<EnvironmentsPage />} />
        <Route path="/environments/new" element={<EnvironmentPage />} />
        <Route path="/environments/:environmentId" element={<EnvironmentPage />} />
        <Route path="/agents" element={<AgentsSettings />} />
        <Route path="/sandboxes" element={<SandboxesSettings />} />
        <Route path="/settings" element={<GeneralSettings />} />
        <Route path="/settings/account" element={<AccountSettings />} />
        <Route path="/settings/appearance" element={<AppearanceSettings />} />
        <Route path="/settings/keyboard" element={<KeyboardSettings />} />
        <Route path="/settings/plan" element={<PlanSettings />} />
        <Route path="/settings/agents" element={<AgentsSettings />} />
        <Route path="/settings/sandboxes" element={<SandboxesSettings />} />
        <Route path="/settings/integrations" element={<IntegrationsSettings />} />
        <Route path="/settings/environments" element={<EnvironmentsPage />} />
        <Route path="/settings/environments/new" element={<EnvironmentPage />} />
        <Route path="/settings/environments/:environmentId" element={<EnvironmentPage />} />
        <Route path="/settings/integrations/github" element={<GithubSettingsPage />} />
        <Route path="/settings/integrations/slack" element={<SlackSettingsPage />} />
        <Route path="/settings/connections" element={<OldConnections />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
