"use client";

import React from "react";

export type ButtonVariant = "gold" | "green" | "blue" | "red" | "white";

const BTN_VARIANT_CLASS: Record<ButtonVariant, string> = {
  gold: "bg-[#FFC700] text-[#111111]",
  green: "bg-[#2FD27A] text-[#111111]",
  blue: "bg-[#4D7CFF] text-white",
  red: "bg-[#FF4D4D] text-white",
  white: "bg-white text-[#111111]",
};

export function Button({
  variant = "gold",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      {...props}
      className={`nb-btn inline-flex min-h-[48px] cursor-pointer items-center justify-center px-5 py-2.5 font-display text-base font-extrabold disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#64748B] disabled:shadow-none ${BTN_VARIANT_CLASS[variant]} ${className}`}
    />
  );
}

export function Card({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={`nb-card p-5 sm:p-6 ${className}`}>{children}</div>;
}

export function Input({
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`nb-input w-full px-4 py-2.5 text-base font-medium focus:outline-none focus:ring-2 focus:ring-[#FFC700] ${className}`}
    />
  );
}

export type BadgeTone = "gold" | "green" | "blue" | "red" | "white" | "dark";

const BADGE_CLASS: Record<BadgeTone, string> = {
  gold: "bg-[#FFC700] text-[#111111]",
  green: "bg-[#2FD27A] text-[#111111]",
  blue: "bg-[#4D7CFF] text-white",
  red: "bg-[#FF4D4D] text-white",
  white: "bg-white text-[#111111]",
  dark: "bg-[#111111] text-white",
};

export function Badge({
  tone = "gold",
  className = "",
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md border-2 border-[#111111] px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide ${BADGE_CLASS[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Alert({
  tone = "red",
  className = "",
  children,
}: {
  tone?: "red" | "green" | "gold" | "blue";
  className?: string;
  children: React.ReactNode;
}) {
  const palette =
    tone === "red"
      ? "bg-[#FF4D4D] text-white"
      : tone === "green"
        ? "bg-[#2FD27A] text-[#111111]"
        : tone === "gold"
          ? "bg-[#FFC700] text-[#111111]"
          : "bg-[#4D7CFF] text-white";
  return (
    <div
      role={tone === "red" ? "alert" : "status"}
      className={`rounded-[12px] border-[3px] border-[#111111] px-4 py-3 text-base font-bold shadow-[4px_4px_0_#111111] ${palette} ${className}`}
    >
      {children}
    </div>
  );
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
}: {
  items: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = item.key === value;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onChange(item.key)}
            className={`nb-btn min-h-[48px] px-4 py-2 font-display text-base font-extrabold ${
              active ? "bg-[#FFC700] text-[#111111]" : "bg-white text-[#111111]"
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111111]/60 p-4">
      <div className="nb-card max-h-[90vh] w-full max-w-lg overflow-y-auto bg-white">
        <div className="mb-4 flex items-center justify-between gap-2 border-b-[3px] border-[#111111] pb-3">
          <h3 className="font-display text-xl font-extrabold text-[#111111]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="nb-btn min-h-[40px] bg-[#FFF6E0] px-3 text-sm font-extrabold text-[#111111]"
          >
            Tutup
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Stepper({
  steps,
  current,
}: {
  steps: { num: number; label: string }[];
  current: number;
}) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {steps.map((s) => {
        const active = current === s.num;
        const done = current > s.num;
        return (
          <div
            key={s.num}
            className={`rounded-[10px] border-[3px] border-[#111111] px-3 py-2 text-sm font-extrabold ${
              active
                ? "bg-[#FFC700] text-[#111111]"
                : done
                  ? "bg-[#2FD27A] text-[#111111]"
                  : "bg-[#FFF6E0] text-[#111111]/60"
            }`}
          >
            <span className="font-mono">{s.num}.</span> {s.label}
          </div>
        );
      })}
    </div>
  );
}

export function TicketCard({
  badge = "Tiket Emas",
  title,
  subtitle,
  code,
  children,
}: {
  badge?: string;
  title: string;
  subtitle?: string;
  code: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-[12px] border-[3px] border-[#111111] bg-[#FFC700] p-5 shadow-[6px_6px_0_#111111] sm:p-7">
      <div className="text-center">
        <Badge tone="green">{badge}</Badge>
        <h2 className="mt-3 font-display text-2xl font-extrabold text-[#111111]">{title}</h2>
        {subtitle && <p className="mt-1 text-base font-semibold text-[#111111]/80">{subtitle}</p>}
      </div>

      <div className="relative my-5 border-t-[3px] border-dashed border-[#111111]" />

      <div className="flex flex-col items-center gap-4">
        <div className="rounded-[12px] border-[3px] border-[#111111] bg-white p-3">{children}</div>
        <p className="rounded-md border-2 border-[#111111] bg-white px-3 py-1 font-mono text-sm font-bold text-[#111111]">
          {code}
        </p>
      </div>
    </div>
  );
}
