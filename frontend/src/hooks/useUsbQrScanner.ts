"use client";

import { useEffect, useRef } from "react";

interface UseUsbQrScannerOptions {
  enabled: boolean;
  onScan: (code: string) => void;
  minLength?: number;
  maxIntervalMs?: number;
}

/**
 * Global keyboard-wedge listener for USB 2D barcode/QR scanners.
 * Captures rapid single-character bursts terminated by Enter even when
 * focus is NOT inside a text input (ignoring normal typing inside form fields).
 */
export function useUsbQrScanner({
  enabled,
  onScan,
  minLength = 6,
  maxIntervalMs = 80,
}: UseUsbQrScannerOptions) {
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;

    let buffer = "";
    let lastKeyTime = 0;

    function isTypingTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return true;
      }
      return target.isContentEditable;
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (isTypingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = Date.now();
      if (e.key === "Enter") {
        const scanned = buffer.trim();
        buffer = "";
        lastKeyTime = 0;
        if (scanned.length >= minLength) {
          e.preventDefault();
          onScanRef.current(scanned);
        }
        return;
      }

      if (e.key.length === 1) {
        if (lastKeyTime > 0 && now - lastKeyTime > maxIntervalMs) {
          buffer = "";
        }
        buffer += e.key;
        lastKeyTime = now;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, minLength, maxIntervalMs]);
}
