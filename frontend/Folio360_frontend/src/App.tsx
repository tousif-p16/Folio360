import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/app/AuthContext';
import { ProtectedRoute } from '@/app/ProtectedRoute';
import { LoadingState } from '@/design/components/EditorialStates';
import { ThemeProvider } from '@/design/theme';
import { ThemeSync } from '@/design/ThemeSync';

const HomePage = lazy(() =>
  import('@/features/home/HomePage').then((m) => ({ default: m.HomePage })),
);

const LoginPage = lazy(() =>
  import('@/features/auth/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const OAuthCallbackPage = lazy(() =>
  import('@/features/auth/OAuthCallbackPage').then((m) => ({
    default: m.OAuthCallbackPage,
  })),
);
const ForgotPasswordPage = lazy(() =>
  import('@/features/auth/PasswordResetPages').then((m) => ({
    default: m.ForgotPasswordPage,
  })),
);
const ResetPasswordPage = lazy(() =>
  import('@/features/auth/PasswordResetPages').then((m) => ({
    default: m.ResetPasswordPage,
  })),
);
const RegisterPage = lazy(() =>
  import('@/features/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const VerificationFailedPage = lazy(() =>
  import('@/features/auth/VerifyEmailPages').then((m) => ({
    default: m.VerificationFailedPage,
  })),
);
const VerificationSentPage = lazy(() =>
  import('@/features/auth/VerifyEmailPages').then((m) => ({
    default: m.VerificationSentPage,
  })),
);
const VerificationSuccessPage = lazy(() =>
  import('@/features/auth/VerifyEmailPages').then((m) => ({
    default: m.VerificationSuccessPage,
  })),
);
const VerifyEmailPage = lazy(() =>
  import('@/features/auth/VerifyEmailPages').then((m) => ({
    default: m.VerifyEmailPage,
  })),
);
const DocumentVaultPage = lazy(() =>
  import('@/features/documents/DocumentVaultPage').then((m) => ({
    default: m.DocumentVaultPage,
  })),
);
const AiSortPage = lazy(() =>
  import('@/features/documents/AiSortPage').then((m) => ({
    default: m.AiSortPage,
  })),
);
const EducationPage = lazy(() =>
  import('@/features/education/EducationPage').then((m) => ({
    default: m.EducationPage,
  })),
);
const ExperiencePage = lazy(() =>
  import('@/features/experience/ExperiencePage').then((m) => ({
    default: m.ExperiencePage,
  })),
);
const OverviewPage = lazy(() =>
  import('@/features/overview/OverviewPage').then((m) => ({
    default: m.OverviewPage,
  })),
);
const ProfileCreationPage = lazy(() =>
  import('@/features/profile/ProfileCreationPage').then((m) => ({
    default: m.ProfileCreationPage,
  })),
);
const ProfilePage = lazy(() =>
  import('@/features/profile/ProfilePage').then((m) => ({
    default: m.ProfilePage,
  })),
);
const PublicProfilePage = lazy(() =>
  import('@/features/profile/PublicProfilePage').then((m) => ({
    default: m.PublicProfilePage,
  })),
);
const ProjectsPage = lazy(() =>
  import('@/features/projects/ProjectsPage').then((m) => ({
    default: m.ProjectsPage,
  })),
);
const ResumesPage = lazy(() =>
  import('@/features/resumes/ResumesPage').then((m) => ({
    default: m.ResumesPage,
  })),
);
const CertificatesPage = lazy(() =>
  import('@/features/certificates/CertificatesPage').then((m) => ({
    default: m.CertificatesPage,
  })),
);
const SettingsPage = lazy(() =>
  import('@/features/settings/SettingsPage').then((m) => ({
    default: m.SettingsPage,
  })),
);
const SharingPage = lazy(() =>
  import('@/features/sharing/SharingPage').then((m) => ({
    default: m.SharingPage,
  })),
);
const SharedBundlePage = lazy(() =>
  import('@/features/sharing/SharedBundlePage').then((m) => ({
    default: m.SharedBundlePage,
  })),
);
const SkillsPage = lazy(() =>
  import('@/features/skills/SkillsPage').then((m) => ({
    default: m.SkillsPage,
  })),
);
const WorkspaceLayout = lazy(() =>
  import('@/layouts/WorkspaceLayout').then((m) => ({
    default: m.WorkspaceLayout,
  })),
);

const RouteFallback: React.FC = () => (
  <div className="flex min-h-[40vh] items-center justify-center px-6 py-12">
    <LoadingState label="Loading view" />
  </div>
);

export const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ThemeSync />
        <BrowserRouter>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/auth/login" element={<LoginPage />} />
            <Route path="/auth/register" element={<RegisterPage />} />
            <Route path="/auth/verify-email" element={<VerifyEmailPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/auth/verification-sent" element={<VerificationSentPage />} />
            <Route path="/auth/verification-success" element={<VerificationSuccessPage />} />
            <Route path="/auth/verification-failed" element={<VerificationFailedPage />} />
            <Route path="/auth/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/auth/callback" element={<OAuthCallbackPage />} />
            <Route path="/auth/oauth/callback" element={<OAuthCallbackPage />} />
            <Route
              path="/onboarding/profile"
              element={
                <ProtectedRoute requireProfileComplete={false}>
                  <ProfileCreationPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/onboarding/username"
              element={<Navigate to="/onboarding/profile" replace />}
            />

            <Route
              path="/workspace"
              element={
                <ProtectedRoute>
                  <WorkspaceLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<OverviewPage />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="education" element={<EducationPage />} />
              <Route path="projects" element={<ProjectsPage />} />
              <Route path="skills" element={<SkillsPage />} />
              <Route path="certificates" element={<CertificatesPage />} />
              <Route path="experience" element={<ExperiencePage />} />
              <Route path="documents" element={<DocumentVaultPage />} />
              <Route path="documents/ai-sort" element={<AiSortPage />} />
              <Route path="resumes" element={<ResumesPage />} />
              <Route path="sharing" element={<SharingPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>

            <Route path="/shared/:token" element={<SharedBundlePage />} />
            <Route path="/u/:slug" element={<PublicProfilePage />} />
            <Route path="/:handle" element={<PublicProfilePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;
