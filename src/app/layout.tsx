import type { Metadata } from "next";
import { Fraunces, IBM_Plex_Mono, Instrument_Sans } from "next/font/google";
import "./globals.css";
import { PwaRegistration } from "./pwa-registration";

const instrumentSans = Instrument_Sans({
  variable: "--font-instrument-sans",
  subsets: ["latin"],
});

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["500", "600"],
});

export const metadata: Metadata = {
  title: "Thrive Bank",
  description: "A Guardian-only family Star Ledger.",
  applicationName: "Thrive Bank",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Thrive Bank",
    statusBarStyle: "default",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body
        className={`${instrumentSans.variable} ${fraunces.variable} ${plexMono.variable}`}
      >
        <PwaRegistration />
        {children}
      </body>
    </html>
  );
}
