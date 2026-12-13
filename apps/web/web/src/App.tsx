// Routes only. Each page file under pages/ is one screen; the shell supplies the frame and the route guards.
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppInfoProvider } from './app-info';
import { SessionProvider } from './session';
import { Shell } from './shell/Shell';
import { CompanyMovedNotice } from './shell/CompanyMovedNotice';
import { SettingsShell } from './shell/SettingsShell';
import { Home } from './pages/Home';
import { BatchesHome } from './pages/BatchesHome';
import { LibraryHome } from './pages/LibraryHome';
import { Templates } from './pages/Templates';
import { CalendarPage } from './pages/Calendar';
import { BrandSettingsPage } from './pages/settings/Brand';
import { AddDesignPage } from './pages/settings/looks/AddDesignPage';
import { DesignRoute, LookRoute } from './pages/settings/looks/LookRoutes';
import { LooksPage } from './pages/settings/looks/LooksPage';
import { PreferencesPage } from './pages/settings/Preferences';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { AcceptInvite } from './pages/AcceptInvite';
import { Activity } from './pages/Activity';
import { AiSettings } from './pages/AiSettings';
import { Audit } from './pages/Audit';
import { BatchReview } from './pages/BatchReview';
import { Batches } from './pages/Batches';
import { PostPage } from './pages/batches/PostPage';
import { PostDesignPage } from './pages/batches/PostDesignPage';
import { ChannelsPage } from './pages/Channels';
import { Login } from './pages/Login';
import { PickCompany } from './pages/PickCompany';
import { SignUp } from './pages/SignUp';
import { CreateCompany } from './pages/CreateCompany';
import { Waitlist } from './pages/Waitlist';
import { SetupPage } from './pages/setup/SetupPage';
import { ResetPassword } from './pages/ResetPassword';
import { CompanyPage } from './pages/settings/Company';
import { Team } from './pages/settings/Team';
import { LibraryItemPage } from './pages/library/LibraryItemPage';
import { UploadPage } from './pages/library/UploadPage';
import { VaultItemPage } from './pages/vault/VaultItemPage';
import { ErrorBoundary } from './shell/ErrorBoundary';
import { UnsavedGuardHost } from '@/hooks/use-unsaved-guard';

// /settings/looks, /settings/looks/series, /settings/looks/mine/designs/x ... keep working at their new address.
function LooksRedirect() {
  const { pathname, search } = useLocation();
  return <Navigate to={`/templates/advanced${pathname.replace(/^\/settings\/looks/, '')}${search}`} replace />;
}

export function App() {
  return (
    <ErrorBoundary>
      <AppInfoProvider>
      <SessionProvider>
        <TooltipProvider delayDuration={200}>
          <UnsavedGuardHost />
          <CompanyMovedNotice />
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/accept-invite" element={<AcceptInvite />} />
            <Route path="/accept-invite/:token" element={<AcceptInvite />} />
            <Route path="/pick-company" element={<PickCompany />} />
            <Route path="/signup" element={<SignUp />} />
            <Route path="/companies/new" element={<CreateCompany />} />
            <Route path="/waiting" element={<Waitlist />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/reset-password/:token" element={<ResetPassword />} />
            {/* The guided first setup: its own calm frame, one step per screen. */}
            <Route path="/setup/:step?" element={<SetupPage />} />
            <Route element={<Shell />}>
              <Route path="/home" element={<Home />} />
              <Route path="/create" element={<Navigate to="/batches" replace />} />
              <Route path="/publish" element={<Navigate to="/batches?tab=publish" replace />} />
              <Route path="/templates" element={<Templates />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/batches" element={<BatchesHome />} />
              <Route path="/batches/new" element={<Batches />} />
              <Route path="/batches/ai-draft" element={<Batches />} />
              <Route path="/batches/:id" element={<BatchReview />} />
              <Route path="/batches/:id/schedule" element={<BatchReview />} />
              <Route path="/batches/:id/posts/new" element={<PostPage />} />
              <Route path="/batches/:id/posts/:postId" element={<PostPage />} />
              <Route path="/batches/:id/posts/:postId/design" element={<PostDesignPage />} />
              <Route path="/vault" element={<Navigate to="/library?tab=facts" replace />} />
              <Route path="/vault/:id" element={<VaultItemPage />} />
              <Route path="/library" element={<LibraryHome />} />
              <Route path="/library/upload" element={<UploadPage />} />
              <Route path="/library/:id" element={<LibraryItemPage />} />
              <Route path="/activity" element={<Activity />} />
              <Route path="/activity/:id" element={<Activity />} />
            </Route>
            <Route element={<SettingsShell />}>
              <Route path="/settings/preferences" element={<PreferencesPage />} />
            </Route>
            {/* The look editor, for owners and admins: Templates, Advanced. */}
            <Route element={<Shell admin />}>
              <Route path="/templates/advanced" element={<LooksPage />} />
              <Route path="/templates/advanced/inspiration" element={<LooksPage tab="inspiration" />} />
              <Route path="/templates/advanced/series" element={<LooksPage tab="series" />} />
              <Route path="/templates/advanced/add-design" element={<AddDesignPage />} />
              <Route path="/templates/advanced/:slug" element={<LookRoute />} />
              <Route path="/templates/advanced/:slug/designs/:id" element={<DesignRoute />} />
            </Route>
            <Route element={<SettingsShell admin />}>
              <Route path="/settings/brand/:section?" element={<BrandSettingsPage />} />
              <Route path="/settings/company" element={<CompanyPage />} />
              <Route path="/settings/team" element={<Team />} />
              <Route path="/settings/channels" element={<ChannelsPage />} />
              <Route path="/settings/ai" element={<AiSettings />} />
              <Route path="/settings/audit" element={<Audit />} />
            </Route>
            {/* Design references moved into Templates, Advanced (Inspiration); Buffer accounts into Channels; the old Looks pages into Advanced. */}
            <Route path="/settings/references" element={<Navigate to="/templates/advanced/inspiration" replace />} />
            <Route path="/settings/looks/*" element={<LooksRedirect />} />
            <Route path="/settings/accounts" element={<Navigate to="/settings/channels#accounts" replace />} />
            <Route path="/settings" element={<Navigate to="/settings/preferences" replace />} />
            {/* The old addresses of the admin pages. */}
            <Route path="/admin/users" element={<Navigate to="/settings/team" replace />} />
            <Route path="/admin/accounts" element={<Navigate to="/settings/channels#accounts" replace />} />
            <Route path="/admin/routing" element={<Navigate to="/settings/channels" replace />} />
            <Route path="/admin/ai" element={<Navigate to="/settings/ai" replace />} />
            <Route path="/admin/audit" element={<Navigate to="/settings/audit" replace />} />
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Routes>
        </TooltipProvider>
        <Toaster position="bottom-right" closeButton />
      </SessionProvider>
      </AppInfoProvider>
    </ErrorBoundary>
  );
}
