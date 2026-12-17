import type { Metadata } from "next";
import { Geist, Geist_Mono, Fraunces } from "next/font/google";
import { getAppUrl } from "@/lib/env";
import { LOOK_FONT_VARIABLES } from "@/lib/look-fonts";
import { SessionProvider } from "next-auth/react";
import { ErrorReporting } from "@/components/error-reporting";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  axes: ["opsz", "SOFT", "WONK"],
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  metadataBase: new URL(getAppUrl()),
  title: {
    default: "Klik: Every phone in the room becomes a camera",
    template: "%s | Klik",
  },
  description:
    "Give your event a QR code. Guests scan it, upload photos and videos from their own phone, and watch one shared gallery fill up live. No app, no account.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${fraunces.variable} ${LOOK_FONT_VARIABLES} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-canvas text-paper">
        <SessionProvider>{children}</SessionProvider>
        <ErrorReporting />
      </body>
    </html>
  );
}
