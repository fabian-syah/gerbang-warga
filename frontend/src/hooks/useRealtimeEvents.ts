"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "@/lib/api";

export interface RealtimeEventPayload {
  type: string;
  ts?: string;
}

export function useRealtimeEvents(
  token: string | null,
  onEvent: (event: RealtimeEventPayload) => void
): { isLive: boolean } {
  const [isLive, setIsLive] = useState(false);
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!token) {
      setIsLive(false);
      return;
    }

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let retryDelay = 1500;

    function connect() {
      if (closed || !token) return;
      const url = `${API_BASE_URL}/api/v1/events/stream?token=${encodeURIComponent(token)}`;
      try {
        es = new EventSource(url, { withCredentials: true });
      } catch {
        setIsLive(false);
        return;
      }

      es.onopen = () => {
        setIsLive(true);
        retryDelay = 1500;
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
          reconnectTimer = setTimeout(() => {
            retryDelay = Math.min(retryDelay * 1.5, 10000);
            connect();
          }, retryDelay);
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
  }, [token]);

  return { isLive };
}
