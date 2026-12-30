"use client";

import { KtpRegistrationFlow } from "@/components/KtpRegistrationFlow";

export default function HomePage() {
  return (
    <main className="glass-ambient-bg min-h-screen overflow-x-hidden">
      <KtpRegistrationFlow mode="warga" variant="glass" />
    </main>
  );
}
