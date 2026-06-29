/**
 * useStreamSnapshot — React hook that subscribes to the globalThis stream session manager.
 * Survives React remounts since state is stored outside the component tree.
 */
"use client";

import { useState, useEffect } from "react";
import { getStreamSnapshot, subscribeStream, type StreamSnapshot } from "@/lib/stream-session-manager";

export function useStreamSnapshot(sessionId: string | null): StreamSnapshot | null {
  const [snapshot, setSnapshot] = useState<StreamSnapshot | null>(
    sessionId ? getStreamSnapshot(sessionId) : null,
  );

  useEffect(() => {
    if (!sessionId) {
      setSnapshot(null);
      return;
    }

    setSnapshot(getStreamSnapshot(sessionId));
    return subscribeStream(sessionId, (event) => {
      if (event.type === "snapshot-updated") {
        setSnapshot(event.snapshot);
      } else if (event.type === "completed" || event.type === "error") {
        setSnapshot(event.snapshot);
      }
    });
  }, [sessionId]);

  return snapshot;
}
