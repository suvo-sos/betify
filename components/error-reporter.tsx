"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { installErrorHandlers, reportError } from "@/lib/error-report";

// Installs the global error handlers once, and catches render errors
// via an error boundary. Anything caught is posted to /api/errors
// (stored in D1) so it can be found and fixed.

type BoundaryProps = { children: React.ReactNode };

type BoundaryState = { hasError: boolean; message: string };

class ErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { hasError: true, message: error?.message || "Something went wrong." };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    reportError({
      message: error?.message || "Render error",
      stack: `${error?.stack ?? ""}\n${info.componentStack ?? ""}`.slice(0, 8000),
      source: "react-error-boundary",
    });
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <p className="text-base font-semibold">Something broke.</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          {this.state.message}
          <br />
          The error was reported so it can be fixed.
        </p>
        <Button type="button" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}

export function ErrorReporter({ children }: { children: React.ReactNode }) {
  React.useEffect(() => {
    installErrorHandlers();
  }, []);
  return <ErrorBoundary>{children}</ErrorBoundary>;
}
