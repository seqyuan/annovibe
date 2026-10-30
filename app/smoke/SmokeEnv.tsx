"use client";

import { createContext, useContext } from "react";
import type { ReactNode } from "react";

/**
 * The smoke pages run in the browser, so the repository root has to arrive from
 * the server: `process.env` and `process.cwd()` do not exist in client bundles
 * (only `NEXT_PUBLIC_*` is inlined), and a hard-coded absolute path breaks on
 * every other machine. `app/smoke/layout.tsx` reads the env and provides it.
 */
const SmokeRepoRootContext = createContext<string | null>(null);

export function SmokeEnvProvider({ repoRoot, children }: { repoRoot: string; children: ReactNode }) {
  return (
    <SmokeRepoRootContext.Provider value={repoRoot}>
      {children}
    </SmokeRepoRootContext.Provider>
  );
}

/** Repository root for smoke fixtures; empty when rendered outside the layout. */
export function useSmokeRepoRoot(): string {
  return useContext(SmokeRepoRootContext) ?? "";
}
