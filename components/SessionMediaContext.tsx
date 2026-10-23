"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Session id for on-demand media fetches.
 *
 * Deferred tool-result images are rendered deep inside the process/tool-call
 * tree, far from ChatWindow. A context avoids threading `sessionId` through
 * half a dozen presentational components.
 */
const SessionMediaContext = createContext<string | null>(null);

export function SessionMediaProvider({
  sessionId,
  children,
}: {
  sessionId: string | null;
  children: ReactNode;
}) {
  return (
    <SessionMediaContext.Provider value={sessionId}>
      {children}
    </SessionMediaContext.Provider>
  );
}

export function useSessionMediaSessionId(): string | null {
  return useContext(SessionMediaContext);
}
