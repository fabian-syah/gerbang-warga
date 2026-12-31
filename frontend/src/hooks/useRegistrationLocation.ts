"use client";

import { useCallback, useEffect, useState } from "react";

export interface RegistrationLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  label: string;
}

export type GeoStatus = "idle" | "loading" | "granted" | "denied" | "error";

export function useRegistrationLocation(enabled = true) {
  const [location, setLocation] = useState<RegistrationLocation | null>(null);
  const [status, setStatus] = useState<GeoStatus>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const requestLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("error");
      setErrorMsg("Perangkat atau browser ini tidak mendukung layanan lokasi (GPS).");
      return;
    }

    setStatus("loading");
    setErrorMsg(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latitude = pos.coords.latitude;
        const longitude = pos.coords.longitude;
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0;
        setLocation({
          latitude,
          longitude,
          accuracy,
          label: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
        });
        setStatus("granted");
        setErrorMsg(null);
      },
      (err) => {
        setLocation(null);
        if (err.code === err.PERMISSION_DENIED) {
          setStatus("denied");
          setErrorMsg(
            "Izin lokasi ditolak. Aktifkan izin lokasi di browser/HP Anda lalu tekan 'Coba Ambil Lokasi Lagi' untuk melanjutkan pendaftaran."
          );
        } else if (err.code === err.TIMEOUT) {
          setStatus("error");
          setErrorMsg(
            "Gagal mengambil lokasi (waktu habis). Pastikan GPS aktif lalu tekan 'Coba Ambil Lokasi Lagi'."
          );
        } else {
          setStatus("error");
          setErrorMsg(
            "Lokasi tidak dapat dideteksi saat ini. Pastikan GPS aktif lalu coba lagi."
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  }, []);

  useEffect(() => {
    if (enabled && status === "idle") {
      requestLocation();
    }
  }, [enabled, status, requestLocation]);

  return { location, status, errorMsg, requestLocation };
}
