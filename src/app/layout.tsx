import type { Metadata, Viewport } from 'next'
import { Bodoni_Moda, IBM_Plex_Mono, Inter_Tight } from 'next/font/google'
import { VENUE_META } from '@/lib/venue'
import './globals.css'

const sans = Inter_Tight({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
  display: 'swap',
})

const serif = Bodoni_Moda({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-serif',
  display: 'swap',
})

const mono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000',
  ),
  title: {
    default: VENUE_META.name,
    template: '%s · ' + VENUE_META.name,
  },
  description:
    'Live seat selection for ' +
    VENUE_META.hall +
    ' — ' +
    VENUE_META.capacity +
    ' seats, three shows, holds that expire.',
}

export const viewport: Viewport = {
  themeColor: '#0e0d0c',
  colorScheme: 'dark',
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={[sans.variable, serif.variable, mono.variable].join(' ')}>
      <body>{children}</body>
    </html>
  )
}
