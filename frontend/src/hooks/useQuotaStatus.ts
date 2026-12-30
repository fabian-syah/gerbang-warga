"use client";

import { useCallback, useEffect, useState } from "react";
import { getQuotaStatus } from "@/lib/api";
import type { QuotaStatus } from "@/types/ocr";

export function useQuotaStatus(pollMs = 15000) {
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await getQuotaStatus();
      setQuota(data);
    } catch {
      // keep previous quota snapshot on transient network glitch
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (pollMs <= 0) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);

  return { quota, loading, refresh };
}
