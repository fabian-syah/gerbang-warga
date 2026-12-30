import { AnakRegistrationFlow } from "@/components/AnakRegistrationFlow";

export default function DaftarAnakPage() {
  return (
    <main className="glass-ambient-bg min-h-screen overflow-x-hidden">
      <AnakRegistrationFlow mode="warga" />
    </main>
  );
}
