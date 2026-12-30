"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AnakRegistrationFlow } from "@/components/AnakRegistrationFlow";
import { clearPetugasToken, getPetugasMe } from "@/lib/api";

export default function PetugasDaftarAnakPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    getPetugasMe()
      .then(() => setReady(true))
      .catch(() => {
        clearPetugasToken();
        router.replace("/petugas/login?next=/petugas/daftar-anak");
      });
  }, [router]);

  if (!ready) {
    return (
      <main className="glass-ambient-bg flex min-h-screen items-center justify-center p-4">
        <div className="rounded-3xl border border-white/70 bg-white/80 px-6 py-4 text-sm font-semibold text-slate-700 shadow-sm backdrop-blur-xl">
          Memeriksa sesi petugas...
        </div>
      </main>
    );
  }

  return (
    <main className="glass-ambient-bg min-h-screen overflow-x-hidden">
      <AnakRegistrationFlow mode="petugas" />
    </main>
  );
}
