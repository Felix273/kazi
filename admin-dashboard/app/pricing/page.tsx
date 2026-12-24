"use client";

import React, { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { useRow } from "@/lib/useRow";
import { Card, ErrorNote, PageHeader, buttonClass, inputClass } from "@/components/ui";

// The rates built into the app, in lib/services/pricing_calculator_service.dart.
const DEFAULTS: Record<string, number> = {
  Cleaning: 250,
  Plumbing: 500,
  Electrical: 500,
  Delivery: 250,
  Security: 300,
  Cooking: 300,
  Childcare: 250,
  Painting: 400,
  Carpentry: 400,
  Gardening: 200,
  Driving: 300,
  Events: 400,
  "Casual Labour": 200,
};

export default function PricingPage() {
  const { row, loading, error: loadError } = useRow("settings/category_rates");
  const [rates, setRates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (loading) return;
    const current: Record<string, string> = {};
    Object.keys(DEFAULTS).forEach((name) => (current[name] = String(DEFAULTS[name])));
    (Array.isArray(row?.rates) ? row!.rates : []).forEach((rate: any) => {
      if (rate.category in DEFAULTS) current[rate.category] = String(rate.baseHourlyRate);
    });
    setRates(current);
  }, [row, loading]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await httpsCallable(functions, "adminSaveCategoryRates")({
        rates: Object.keys(rates).map((category) => ({ category, baseHourlyRate: Number(rates[category]) })),
      });
      setSaved(true);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Category rates"
        description="The hourly rates behind the pay suggestion employers see when they post a job. Employers can still offer any salary."
      />
      {loadError && <ErrorNote>{loadError}</ErrorNote>}
      <Card>
        <form onSubmit={save} className="space-y-5">
          {loading && <p className="text-sm text-slate-600">Loading…</p>}
          <fieldset disabled={busy || loading || Boolean(loadError)} className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <legend className="sr-only">Hourly rate for each category</legend>
            {Object.keys(rates).map((category) => (
              <label key={category} className="text-sm font-medium text-slate-800">
                {category} (KES per hour)
                <input
                  type="number"
                  required
                  min={50}
                  max={10000}
                  className={`${inputClass} mt-1`}
                  value={rates[category]}
                  onChange={(event) => {
                    setSaved(false);
                    setRates({ ...rates, [category]: event.target.value });
                  }}
                />
              </label>
            ))}
          </fieldset>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="flex items-center gap-3">
            <button className={buttonClass("primary")} disabled={busy || loading || Boolean(loadError)}>
              {busy ? "Saving…" : "Save rates"}
            </button>
            {saved && (
              <p role="status" className="text-sm text-slate-700">
                Saved. The app uses the new rates the next time it opens.
              </p>
            )}
          </div>
        </form>
      </Card>
    </>
  );
}
