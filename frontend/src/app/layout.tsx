import type { Metadata } from "next";
import "./globals.css";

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
    <html lang="id">
      <body className="min-h-screen bg-[#FFF6E0] font-sans text-base text-[#111111] antialiased">
        {children}
      </body>
    </html>
  );
}
