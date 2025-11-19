import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Surfer Big Wave Video',
  description: 'Generate a video of a surfer riding a big wave',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
