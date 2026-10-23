export interface DocumentAttentionState {
  visibilityState: DocumentVisibilityState;
  hasFocus: boolean;
}

export interface BrowserNotificationEnvironment {
  createNotification?: (title: string, options?: NotificationOptions) => Notification;
  permission?: NotificationPermission;
}

/**
 * Only interrupt users when they are looking at another tab or app. Showing a
 * notification while the chat is focused is noise.
 */
export function shouldShowBrowserNotification(
  state: DocumentAttentionState = {
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
  },
): boolean {
  return state.visibilityState !== "visible" || !state.hasFocus;
}

export function canShowBrowserNotification(env: BrowserNotificationEnvironment = {}): boolean {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  const permission = env.permission ?? (typeof Notification !== "undefined" ? Notification.permission : undefined);
  return permission === "granted";
}

/** Ask for permission from a user gesture (send / run shell). Best-effort. */
export async function requestNotificationPermission(): Promise<NotificationPermission | null> {
  if (typeof window === "undefined" || !("Notification" in window)) return null;
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return null;
  }
}

export function showBrowserNotification(options: {
  title: string;
  body: string;
  tag?: string;
  onClick?: () => void;
}, env: BrowserNotificationEnvironment = {}): boolean {
  if (!canShowBrowserNotification(env)) return false;
  try {
    const notification = (env.createNotification ?? ((title, opts) => new Notification(title, opts)))(
      options.title,
      {
        body: options.body,
        tag: options.tag,
        silent: false,
      },
    );
    notification.onclick = () => {
      try { window.focus(); } catch { /* ignore */ }
      options.onClick?.();
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}
