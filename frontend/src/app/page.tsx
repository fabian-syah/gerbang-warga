import { KtpRegistrationFlow } from "@/components/KtpRegistrationFlow";

export default function HomePage() {
  return (
    <main className="min-h-screen bg-[#F8FAFC]">
      <KtpRegistrationFlow mode="warga" />
    </main>
  );
}
