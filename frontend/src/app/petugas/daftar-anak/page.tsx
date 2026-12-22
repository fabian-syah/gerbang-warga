"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AnakRegistrationFlow } from "@/components/AnakRegistrationFlow";
import { clearPetugasToken, getPetugasMe, getPetugasToken } from "@/lib/api";

export default function PetugasDaftarAnakPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const token = getPetugasToken();
    if (!token) {
      router.replace("/petugas/login");
      return;
    }
    getPetugasMe(token)
      .then(() => setReady(true))
      .catch(() => {
        clearPetugasToken();
        router.replace("/petugas/login");
      });
  }, [router]);

  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#FFF6E0] p-4">
        <div className="rounded-[12px] border-[3px] border-[#111111] bg-white px-6 py-4 text-base font-bold text-[#111111] shadow-[4px_4px_0_#111111]">
          Memeriksa sesi petugas...
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#FFF6E0]">
      <AnakRegistrationFlow mode="petugas" />
    </main>
  );
}
