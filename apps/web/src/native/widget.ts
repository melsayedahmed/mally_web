/**
 * The bridge to the native home-screen widget (the Android / iOS app shell).
 *
 * In the native app, this page runs inside Capacitor's web view and the
 * native side registers the "QuickEntryWidget" plugin. In a normal browser
 * (the PWA) none of this exists: `widgetAvailable()` is false and nothing
 * here does anything.
 *
 * The device token goes from the server's answer straight to the native
 * side, which keeps it in the platform's secure storage (Android Keystore /
 * iOS Keychain shared with the widget). The web app never stores it.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { amountsHidden, onPrivacyChange } from '../lib/privacy';

export interface WidgetStatus {
  linked: boolean;
  /** The server the widget talks to (this app's own origin when it was linked). */
  baseUrl: string | null;
}

interface QuickEntryWidgetPlugin {
  status(): Promise<WidgetStatus>;
  link(options: { token: string; baseUrl: string; deviceId: number }): Promise<void>;
  unlink(): Promise<{ deviceId: number | null }>;
  /** Ask the OS to redraw the widget (its figures after a change in the app). */
  refresh(): Promise<void>;
  /** The app's privacy mode: the widget hides its figures while it is on. */
  setAmountsHidden(options: { hidden: boolean }): Promise<void>;
  /** Android: ask the launcher to place the widget (system confirmation). iOS: not possible (false). */
  pin(): Promise<{ requested: boolean }>;
}

const plugin = registerPlugin<QuickEntryWidgetPlugin>('QuickEntryWidget');

export const widgetAvailable = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('QuickEntryWidget');
export const nativePlatform = (): 'android' | 'ios' | null => {
  const p = Capacitor.getPlatform();
  return p === 'android' || p === 'ios' ? p : null;
};

export const widget = {
  status: (): Promise<WidgetStatus> => (widgetAvailable() ? plugin.status() : Promise.resolve({ linked: false, baseUrl: null })),
  link: (token: string, deviceId: number) => plugin.link({ token, deviceId, baseUrl: window.location.origin }),
  unlink: () => plugin.unlink(),
  pin: () => plugin.pin(),
  refresh: () => (widgetAvailable() ? plugin.refresh().catch(() => undefined) : Promise.resolve()),
};

/**
 * Leaving the app (switching to the home screen): let the widget show the latest figures — and
 * hide them while the app's privacy mode is on.
 */
export function refreshWidgetWhenHidden(): void {
  if (!widgetAvailable()) return;
  let last: boolean | null = null;
  const syncPrivacy = () => {
    const hidden = amountsHidden();
    if (hidden !== last) void plugin.setAmountsHidden({ hidden }).catch(() => undefined);
    last = hidden;
  };
  onPrivacyChange(syncPrivacy);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    syncPrivacy();
    void widget.refresh();
  });
}
