"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { ErrorNote, buttonClass, inputClass } from "@/components/ui";

export interface Field {
  name: string;
  label: string;
  type?: "text" | "textarea" | "number" | "select";
  options?: { value: string; label: string }[];
  hint?: string;
  initial?: string;
  /** Hides the field until this is true. Hidden fields are not sent. */
  when?: (values: Record<string, string>) => boolean;
}

/**
 * A button that opens a dialog, collects what the action needs and calls a
 * function. The dialog stays open with the reason when the server refuses.
 */
export function ActionButton({
  label,
  title,
  description,
  confirm,
  action,
  data,
  fields = [],
  kind = "plain",
  onDone,
}: {
  label: string;
  title: string;
  description: React.ReactNode;
  confirm: string;
  action: string;
  data: Record<string, unknown>;
  fields?: Field[];
  kind?: "primary" | "danger" | "plain";
  onDone?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  const start = () => {
    setValues(Object.fromEntries(fields.map((field) => [field.name, field.initial || ""])));
    setError(null);
    setOpen(true);
  };
  const visible = fields.filter((field) => !field.when || field.when(values));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const sent = Object.fromEntries(
        visible.map((field) => [
          field.name,
          field.type === "number" ? Number(values[field.name]) : values[field.name],
        ])
      );
      await httpsCallable(functions, action)({ ...data, ...sent });
      setOpen(false);
      onDone?.();
    } catch (failure) {
      setError((failure as Error).message || "This did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className={buttonClass(kind)} onClick={start}>
        {label}
      </button>
      {open && (
        <dialog
          ref={dialog}
          aria-labelledby={`${id}-title`}
          onClose={() => setOpen(false)}
          onCancel={(event) => busy && event.preventDefault()}
          className="w-full max-w-md rounded-xl p-0 text-left whitespace-normal backdrop:bg-slate-900/50"
        >
          <form onSubmit={submit} className="p-6 space-y-4">
            <div>
              <h2 id={`${id}-title`} className="text-lg font-semibold text-slate-900">
                {title}
              </h2>
              <div className="text-sm text-slate-700 mt-1">{description}</div>
            </div>
            {visible.map((field) => {
              const shared = {
                id: `${id}-${field.name}`,
                required: true,
                value: values[field.name] ?? "",
                className: inputClass,
                onChange: (
                  event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
                ) => setValues({ ...values, [field.name]: event.target.value }),
              };
              return (
                <div key={field.name}>
                  <label htmlFor={shared.id} className="block text-sm font-medium text-slate-800 mb-1">
                    {field.label}
                  </label>
                  {field.type === "select" ? (
                    <select {...shared}>
                      <option value="" disabled>
                        Choose…
                      </option>
                      {field.options?.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : field.type === "textarea" ? (
                    <textarea {...shared} rows={3} minLength={3} maxLength={500} />
                  ) : (
                    <input {...shared} type={field.type || "text"} step="any" autoComplete="off" />
                  )}
                  {field.hint && <p className="text-sm text-slate-600 mt-1">{field.hint}</p>}
                </div>
              );
            })}
            {error && <ErrorNote>{error}</ErrorNote>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} className={buttonClass()} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" disabled={busy} className={buttonClass(kind === "danger" ? "danger" : "primary")}>
                {busy ? "Working…" : confirm}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}

export const reasonField = (hint: string): Field => ({
  name: "reason",
  label: "Reason",
  type: "textarea",
  hint,
});
