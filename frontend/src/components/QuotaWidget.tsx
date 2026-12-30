"use client";

import type { QuotaStatus } from "@/types/ocr";

interface QuotaWidgetProps {
  quota: QuotaStatus | null;
  compact?: boolean;
}

function pct(count: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((count / limit) * 100));
}

export function QuotaWidget({ quota, compact = false }: QuotaWidgetProps) {
  if (!quota) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white/80 p-3 text-xs font-medium text-slate-500">
        Memuat kuota...
      </div>
    );
  }

  const dewasaPct = pct(quota.dewasa_count, quota.dewasa_limit);
  const anakPct = pct(quota.anak_count, quota.anak_limit);
  const totalPct = pct(quota.total_count, quota.total_limit);

  return (
    <div
      className={`rounded-2xl border border-slate-200/80 bg-white/80 ${
        compact ? "space-y-2.5 p-3" : "space-y-3 p-4"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Kuota Realtime
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase ${
            quota.all_closed
              ? "bg-rose-100 text-rose-700"
              : "bg-emerald-100 text-emerald-700"
          }`}
        >
          {quota.all_closed ? "Penuh" : "Buka"}
        </span>
      </div>

      <div className="space-y-2">
        <div>
          <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
            <span>Dewasa</span>
            <span className="font-mono text-slate-900">
              {quota.dewasa_count} / {quota.dewasa_limit}
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
            <div
              className={`h-full rounded-full transition-all ${
                quota.dewasa_closed ? "bg-rose-500" : "bg-sky-500"
              }`}
              style={{ width: `${dewasaPct}%` }}
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
            <span>Anak</span>
            <span className="font-mono text-slate-900">
              {quota.anak_count} / {quota.anak_limit}
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
            <div
              className={`h-full rounded-full transition-all ${
                quota.anak_closed ? "bg-rose-500" : "bg-emerald-500"
              }`}
              style={{ width: `${anakPct}%` }}
            />
          </div>
        </div>

        <div className="border-t border-slate-200/70 pt-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-900">
            <span>Total</span>
            <span className="font-mono">
              {quota.total_count} / {quota.total_limit.toLocaleString("id-ID")}
            </span>
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
            <div
              className={`h-full rounded-full transition-all ${
                quota.all_closed ? "bg-rose-600" : "bg-slate-900"
              }`}
              style={{ width: `${totalPct}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
