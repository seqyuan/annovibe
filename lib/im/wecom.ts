/**
 * WeCom (企业微信) WebSocket protocol client.
 * Adapted from @pianno/channel-wecom.
 */
import WebSocket from "ws";

const REVISION_DIGITS = ["\u200b", "\u200c", "\u200d", "\u2060", "\ufeff"] as const;
const REVISION_SUFFIX_PATTERN = /[\u200b\u200c\u200d\u2060\ufeff]+$/u;

export type WeComWsFrame = {
  cmd?: string;
  headers?: { req_id?: string };
  body?: Record<string, unknown>;
  errcode?: number;
  errmsg?: string;
};

export interface WeComTransport {
  sendText(reqId: string, text: string): Promise<void>;
  overwriteText(reqId: string, text: string): Promise<void>;
}

export interface StreamingReplyHandle {
  beginProcessing(): Promise<void>;
  refreshProcessing(elapsedSeconds: number): Promise<void>;
  /** Buffer text and push at most every ~300ms to avoid rate limiting. */
  schedulePush(text: string): void;
  /** Push text immediately (bypass throttle). */
  push(text: string): Promise<void>;
  finish(text: string): Promise<void>;
  fail(text: string): Promise<void>;
}

export type WeComWsClientOptions = {
  botId: string;
  botSecret: string;
  wsUrl?: string;
  heartbeatIntervalMs?: number;
  onMessage: (frame: WeComWsFrame) => Promise<void>;
};

export class WeComLiveReply implements StreamingReplyHandle {
  private revision = 0;
  private readonly pushIntervalMs = 300;
  private lastPushAt = 0;
  private pendingText: string | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pushChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly transport: WeComTransport,
    private readonly reqId: string,
  ) {}

  async beginProcessing(): Promise<void> {
    await this.pushImmediate(formatProcessingPlaceholder(1));
  }

  async refreshProcessing(elapsedSeconds: number): Promise<void> {
    await this.pushImmediate(formatProcessingPlaceholder(elapsedSeconds));
  }

  /** Buffer text and push at most every pushIntervalMs to avoid WeCom rate limiting. */
  schedulePush(text: string): void {
    this.pendingText = text;
    const now = Date.now();
    if (now - this.lastPushAt >= this.pushIntervalMs) {
      void this.flushPush();
      return;
    }
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      void this.flushPush();
    }, this.pushIntervalMs - (now - this.lastPushAt));
  }

  /** Push text immediately (bypass throttle). Use for final delivery. */
  async push(text: string): Promise<void> {
    await this.pushImmediate(text);
  }

  async finish(text: string): Promise<void> {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    this.pendingText = null;
    await this.pushImmediate(text);
  }

  async fail(text: string): Promise<void> {
    await this.finish(text);
  }

  private async flushPush(): Promise<void> {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    const text = this.pendingText;
    if (text === null) return;
    this.pendingText = null;
    await this.pushImmediate(text);
  }

  private async pushImmediate(text: string): Promise<void> {
    this.pushChain = this.pushChain.then(async () => {
      await this.transport.overwriteText(
        this.reqId,
        applyWeComRevisionSuffix(text, this.nextRevision()),
      );
      this.lastPushAt = Date.now();
    });
    await this.pushChain;
  }

  private nextRevision(): number {
    this.revision += 1;
    return this.revision;
  }
}

export class WeComWsClient {
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly pendingAcks = new Map<string, {
    resolve: () => void;
    reject: (error: Error) => void;
    timeout: NodeJS.Timeout;
  }>();
  private readonly authenticated = createDeferred<void>();

  constructor(private readonly options: WeComWsClientOptions) {}

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (this.isConnected) return;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.options.wsUrl?.trim() || "wss://openws.work.weixin.qq.com");
      this.ws = ws;
      ws.once("open", () => resolve());
      ws.once("error", (error) => reject(error));
      ws.on("error", () => undefined);
      ws.on("message", (raw) => { void this.handleFrame(String(raw)); });
      ws.on("close", () => {
        this.stopHeartbeat();
        this.rejectPendingAcks(new Error("wecom websocket closed"));
      });
    });

    await this.sendFrame({
      cmd: "aibot_subscribe",
      headers: { req_id: `aibot_subscribe_${Date.now()}` },
      body: {
        bot_id: this.options.botId,
        secret: this.options.botSecret,
      },
    });
  }

  async waitAuthenticated(timeoutMs = 10_000): Promise<boolean> {
    const timer = setTimeout(() => {
      this.authenticated.reject(new Error("wecom authentication timeout"));
    }, timeoutMs);
    try {
      await this.authenticated.promise;
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async replyStream(reqId: string, streamId: string, content: string, finish: boolean): Promise<void> {
    await this.sendFrame({
      cmd: "aibot_respond_msg",
      headers: { req_id: reqId },
      body: { msgtype: "stream", stream: { id: streamId, content, finish } },
    });
    if (!finish) return;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingAcks.delete(reqId);
        reject(new Error(`wecom reply ack timeout for ${reqId}`));
      }, 5_000);
      this.pendingAcks.set(reqId, { resolve, reject, timeout });
    }).catch(() => undefined);
  }

  async disconnect(): Promise<void> {
    this.stopHeartbeat();
    this.rejectPendingAcks(new Error("wecom websocket disconnected"));
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    await new Promise<void>((resolve) => {
      ws.once("close", () => resolve());
      ws.close();
    });
  }

  private async handleFrame(frameText: string): Promise<void> {
    const frame = JSON.parse(frameText) as WeComWsFrame;
    const reqId = frame.headers?.req_id?.trim();

    if (reqId && this.pendingAcks.has(reqId)) {
      const pending = this.pendingAcks.get(reqId);
      if (pending) {
        this.pendingAcks.delete(reqId);
        clearTimeout(pending.timeout);
        if ((frame.errcode ?? 0) !== 0) {
          pending.reject(new Error(frame.errmsg || "wecom reply ack failed"));
        } else {
          pending.resolve();
        }
      }
      return;
    }

    if (reqId?.startsWith("aibot_subscribe_")) {
      if ((frame.errcode ?? 0) !== 0) {
        this.authenticated.reject(new Error(frame.errmsg || "wecom authentication failed"));
        return;
      }
      this.authenticated.resolve();
      this.startHeartbeat();
      return;
    }

    if (reqId?.startsWith("ping_")) return;

    if (frame.cmd === "aibot_msg_callback" || frame.cmd === "aibot_event_callback") {
      await this.options.onMessage(frame);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const intervalMs = Math.max(1_000, this.options.heartbeatIntervalMs ?? 30_000);
    this.heartbeatTimer = setInterval(() => {
      void this.sendFrame({ cmd: "ping", headers: { req_id: `ping_${Date.now()}` } }).catch(() => undefined);
    }, intervalMs);
  }

  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private async sendFrame(frame: WeComWsFrame): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("wecom websocket not connected");
    }
    this.ws.send(JSON.stringify(frame));
  }

  private rejectPendingAcks(error: Error): void {
    for (const [reqId, pending] of this.pendingAcks) {
      this.pendingAcks.delete(reqId);
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
  }
}

export function extractWeComInboundMessage(frame: WeComWsFrame): {
  reqId: string;
  userId: string;
  chatId: string | null;
  content: string;
  mentionedBot: boolean;
} | null {
  const reqId = frame.headers?.req_id?.trim();
  const body = frame.body;
  if (!reqId || !body || body.msgtype !== "text") return null;

  const from = asRecord(body.from);
  const rawUserId = typeof from?.userid === "string" ? from.userid.trim() : "";
  const textBody = asRecord(body.text);
  let content = typeof textBody?.content === "string" ? textBody.content.trim() : "";
  if (!rawUserId || !content) return null;

  const chatId = resolveOptionalString(body.chat_id) || resolveOptionalString(body.room_id) || null;
  let mentionedBot = false;
  if (chatId) {
    const mentions = content.match(/<@[^>]+>\s*/g);
    if (mentions && mentions.length > 0) {
      mentionedBot = true;
      content = content.replace(/<@[^>]+>\s*/g, "").trim();
    }
    if (!content) return null;
  }

  return { reqId, userId: rawUserId, chatId, content, mentionedBot };
}

export function formatProcessingPlaceholder(elapsedSeconds: number): string {
  return `(working ${elapsedSeconds}s)`;
}

export function applyWeComRevisionSuffix(text: string, revision: number): string {
  return `${text}${encodeRevision(revision)}`;
}

export function stripWeComRevisionSuffix(text: string): string {
  return text.replace(REVISION_SUFFIX_PATTERN, "");
}

function encodeRevision(revision: number): string {
  const base = REVISION_DIGITS.length;
  let remaining = Math.max(1, revision);
  let encoded = "";
  while (remaining > 0) {
    const digit = remaining % base;
    encoded += REVISION_DIGITS[digit];
    remaining = Math.floor(remaining / base);
  }
  return encoded;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function resolveOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
