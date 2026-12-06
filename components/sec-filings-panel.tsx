"use client";

import { useEffect, useState } from "react";

type Filing = {
  form: string;
  filingDate: string;
  accessionNumber: string;
  primaryDocument: string;
  url: string;
};

export function SecFilingsPanel({ symbol }: { symbol: string }) {
  const [filings, setFilings] = useState<Filing[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFilings(null);
    setError(false);
    fetch(`/api/filings?symbol=${encodeURIComponent(symbol)}`)
      .then((res) => {
        if (!res.ok) throw new Error("filings unavailable");
        return res.json() as Promise<{ filings?: Filing[] }>;
      })
      .then((data) => {
        if (!cancelled) setFilings(data.filings ?? []);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">SEC Filings</h3>
        <span className="font-mono text-xs text-muted-foreground">{symbol}</span>
      </div>
      {filings === null && !error && (
        <p className="py-2 text-sm text-muted-foreground">Loading filings…</p>
      )}
      {error && <p className="py-2 text-sm text-muted-foreground">SEC filings unavailable</p>}
      {filings !== null && !error && filings.length === 0 && (
        <p className="py-2 text-sm text-muted-foreground">
          No SEC filings found for this symbol
        </p>
      )}
      {filings !== null && !error && filings.length > 0 && (
        <ul className="divide-y divide-border">
          {filings.map((f) => (
            <li key={f.accessionNumber} className="flex items-center justify-between gap-2 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs font-semibold text-foreground">
                  {f.form}
                </span>
                <span className="truncate text-sm text-muted-foreground">
                  {new Date(`${f.filingDate}T00:00:00Z`).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </span>
              </span>
              <a
                href={f.url}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-sm font-medium text-primary hover:underline"
              >
                Open
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
