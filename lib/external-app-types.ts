export type ExternalAppType = "stexp" | "h5adexp";
export type ExternalAppStatus = "starting" | "running" | "stopped" | "error";

export interface SerializedExternalApp {
  id: string;
  appType: ExternalAppType;
  title: string;
  filePath: string;
  cwd: string;
  sessionId: string | null;
  port: number;
  pid: number | null;
  status: ExternalAppStatus;
  url: string;
  directUrl: string;
  startedAt: string;
  lastActivity: string;
  uptimeMs: number | null;
  rssBytes: number | null;
  running: boolean;
  logs: string[];
  error?: string;
}
