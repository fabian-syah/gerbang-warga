import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Gerbang Warga — Pendaftaran & Tiket QR",
  description: "Foto KTP dan wajah untuk pendaftaran warga dan pembuatan tiket QR masuk.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body className="min-h-screen bg-[#F8FAFC] font-sans text-base text-[#0F172A] antialiased">
        {children}
      </body>
    </html>
  );
}
