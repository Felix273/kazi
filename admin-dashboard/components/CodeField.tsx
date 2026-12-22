import React from "react";
import { inputClass } from "@/components/ui";

export function CodeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="block text-sm font-medium text-slate-800">
      6-digit code
      <input
        required
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        title="The 6 digits in your authenticator app"
        className={`${inputClass} mt-1 tabular-nums`}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 6))}
      />
    </label>
  );
}
