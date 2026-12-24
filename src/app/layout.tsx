import type { Metadata, Viewport } from 'next';
import './globals.css';
import AppShell from '@/components/AppShell';
import ErrorBoundary from '@/components/ErrorBoundary';
import { ModeProvider } from '@/components/ModeProvider';
import { ToastProvider } from '@/components/Toast';

export const metadata: Metadata = {
  title: '가계부',
  description: '간단하게 쓰는 나의 가계부',
  appleWebApp: {
    capable: true,
    title: '가계부',
    statusBarStyle: 'default',
  },
};

export const viewport: Viewport = {
  // The page background, so the status bar reads as part of the screen.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F2F4F6' },
    { media: '(prefers-color-scheme: dark)', color: '#0F1216' },
  ],
  colorScheme: 'light dark',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // Without this, iOS reports env(safe-area-inset-*) as 0 and the bottom nav
  // sits under the home indicator in the installed app.
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="min-h-full">
        <ErrorBoundary>
          <ModeProvider>
            <ToastProvider>
              <AppShell>{children}</AppShell>
            </ToastProvider>
          </ModeProvider>
        </ErrorBoundary>
      </body>
    </html>
  );
}
