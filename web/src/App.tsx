import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { MarketingLayout } from './components/layout/MarketingLayout';
import { AppShell } from './components/layout/AppShell';
import { RequireAuth } from './components/RequireAuth';
import { LandingPage } from './pages/marketing/LandingPage';
import { PricingPage } from './pages/marketing/PricingPage';
import { PrivacyPage } from './pages/legal/PrivacyPage';
import { TermsPage } from './pages/legal/TermsPage';
import { DataDeletionPage } from './pages/legal/DataDeletionPage';
import { SignInPage } from './pages/auth/SignInPage';
import { SignUpPage } from './pages/auth/SignUpPage';
import { ChoosePlanPage } from './pages/ChoosePlanPage';
import { BillingReturnPage } from './pages/BillingReturnPage';
import { ComposePage } from './pages/app/ComposePage';
import { CreatePostPage } from './pages/app/CreatePostPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { InvitePage } from './pages/InvitePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PublishProvider } from './lib/publishing/PublishProvider';
import { usePageMetadata } from './lib/seo';
import { HomePage } from './pages/app/HomePage';
import { PostsPage } from './pages/app/PostsPage';
import { ConnectionsPage } from './pages/app/ConnectionsPage';
import { SettingsLayout } from './pages/app/settings/SettingsLayout';
import { ProfileSettings } from './pages/app/settings/ProfileSettings';
import { WorkspaceSettings } from './pages/app/settings/WorkspaceSettings';
import { MembersSettings } from './pages/app/settings/MembersSettings';
import { BillingSettings } from './pages/app/settings/BillingSettings';
import { UsageSettings } from './pages/app/settings/UsageSettings';
import { DangerSettings } from './pages/app/settings/DangerSettings';

export function App() {
  const { pathname, hash, state, key } = useLocation();
  usePageMetadata();

  // Sections on the homepage (the product ones and the FAQ) are reached with
  // router state, so the address stays a clean path instead of a hash URL. The
  // location key makes clicking the same link again scroll back to it.
  const section = (state as { scrollTo?: string } | null)?.scrollTo;
  useEffect(() => {
    const id = section ?? (hash ? hash.slice(1) : null);
    const target = id ? document.getElementById(id) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash, section, key]);

  return (
    <Routes>
      <Route element={<MarketingLayout />}>
        <Route index element={<LandingPage />} />
        <Route path="pricing" element={<PricingPage />} />
        <Route path="privacy" element={<PrivacyPage />} />
        <Route path="terms" element={<TermsPage />} />
        <Route path="data-deletion" element={<DataDeletionPage />} />
      </Route>

      {/* Clerk's components use sub-paths for their own steps. */}
      <Route path="sign-in/*" element={<SignInPage />} />
      <Route path="sign-up/*" element={<SignUpPage />} />

      <Route element={<RequireAuth />}>
        <Route path="choose-plan" element={<ChoosePlanPage />} />
        <Route path="billing/return" element={<BillingReturnPage />} />
        <Route path="onboarding" element={<OnboardingPage />} />
        <Route path="invite/:token" element={<InvitePage />} />
        <Route
          path="app"
          element={
            <PublishProvider>
              <AppShell />
            </PublishProvider>
          }
        >
          <Route index element={<Navigate to="home" replace />} />
          <Route path="home" element={<HomePage />} />
          <Route path="create" element={<CreatePostPage />} />
          <Route path="compose" element={<ComposePage />} />
          <Route path="posts" element={<PostsPage />} />
          <Route path="connections" element={<ConnectionsPage />} />
          <Route path="settings" element={<SettingsLayout />}>
            <Route index element={<Navigate to="profile" replace />} />
            <Route path="profile" element={<ProfileSettings />} />
            <Route path="workspace" element={<WorkspaceSettings />} />
            <Route path="members" element={<MembersSettings />} />
            <Route path="billing" element={<BillingSettings />} />
            <Route path="usage" element={<UsageSettings />} />
            <Route path="danger" element={<DangerSettings />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
