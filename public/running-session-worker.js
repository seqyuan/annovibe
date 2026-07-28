/* SharedWorker: one running-session SSE connection per browser origin. */

const ports = new Set();
let source = null;
let lastSnapshot = null;

function post(port, message) {
  try {
    port.postMessage(message);
    return true;
  } catch {
    ports.delete(port);
    return false;
  }
}

function broadcast(message) {
  for (const port of [...ports]) post(port, message);
}

function closeSourceIfUnused() {
  if (ports.size > 0 || !source) return;
  source.close();
  source = null;
  lastSnapshot = null;
}

function removePort(port) {
  ports.delete(port);
  try { port.close(); } catch { /* already closed */ }
  closeSourceIfUnused();
}

function ensureSource() {
  if (source) return;
  source = new EventSource("/api/agent/running/events");
  source.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.type !== "running" || !Array.isArray(payload.runningSessionIds)) return;
      lastSnapshot = payload.runningSessionIds;
      broadcast({ type: "running", runningSessionIds: lastSnapshot });
    } catch {
      // EventSource remains connected after a malformed frame.
    }
  };
  source.onerror = () => {
    broadcast({ type: "transport", state: "reconnecting" });
  };
}

self.onconnect = (event) => {
  const port = event.ports[0];
  ports.add(port);
  port.onmessage = (message) => {
    if (message.data?.type === "disconnect") {
      removePort(port);
      return;
    }
    if (message.data?.type === "subscribe") {
      ensureSource();
      if (lastSnapshot) {
        post(port, { type: "running", runningSessionIds: lastSnapshot });
      }
    }
  };
  port.start();
  ensureSource();
};
