"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "@/lib/api";

export interface RealtimeEventPayload {
  type: string;
  ts?: string;
}

export function useRealtimeEvents(
  enabled: boolean,
  onEvent: (event: RealtimeEventPayload) => void
): { isLive: boolean } {
  const [isLive, setIsLive] = useState(false);
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!enabled) {
      setIsLive(false);
      return;
    }

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let retryDelay = 2000;

    function connect() {
      if (closed || !enabled) return;
      const url = `${API_BASE_URL}/api/v1/events/stream`;
      try {
        es = new EventSource(url, { withCredentials: true });
      } catch {
        setIsLive(false);
        return;
      }

      es.onopen = () => {
        setIsLive(true);
        retryDelay = 2000;
      };

      es.onmessage = (e) => {
        try {
          const parsed = JSON.parse(e.data) as RealtimeEventPayload;
          if (parsed && typeof parsed.type === "string") {
            if (parsed.type === "connected") {
              setIsLive(true);
              return;
            }
            onEventRef.current(parsed);
          }
        } catch {
          // ignore malformed keep-alive/event payloads
        }
      };

      es.onerror = () => {
        setIsLive(false);
        es?.close();
        es = null;
        if (!closed) {
          // Exponential backoff with small jitter (max 30s) — never reloads page or clears scan state
          const jitter = Math.floor(Math.random() * 800);
          const waitMs = Math.min(retryDelay + jitter, 30000);
          reconnectTimer = setTimeout(() => {
            retryDelay = Math.min(retryDelay * 2, 30000);
            connect();
          }, waitMs);
        }
      };
    }

    connect();

    return () => {
      closed = true;
      setIsLive(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [enabled]);

  return { isLive };
}
