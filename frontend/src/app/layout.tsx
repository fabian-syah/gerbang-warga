import type { Metadata } from "next";
import { Lexend, Space_Mono } from "next/font/google";
import "./globals.css";

const lexend = Lexend({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-lexend",
  display: "swap",
});

const spaceMono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-space-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Gerbang Warga — Pendaftaran & Tiket QR Emas",
  description:
    "Pendaftaran warga dewasa (KTP) dan anak, tiket QR, check-in booth, dan undian berhadiah.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" className={`${lexend.variable} ${spaceMono.variable}`}>
      <body className="min-h-screen bg-[#FFF6E0] font-sans text-base text-[#111111] antialiased">
        {children}
      </body>
    </html>
  );
}
