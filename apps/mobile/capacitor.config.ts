/**
 * The native app shell. It shows the same web app as the PWA, loaded from
 * the server (PFM_SERVER_URL), so the session cookie, the API and every
 * screen are exactly the PWA's — nothing is duplicated in the native app
 * except the home-screen widget and its quick-entry form.
 *
 * PFM_SERVER_URL is read when `cap sync` runs. Without it the app points at
 * the development server on this computer as seen from the Android emulator
 * (10.0.2.2). Set it to your production address only once the server has
 * migration 0071 (device links) — see docs/native-widget.md.
 */
import type { CapacitorConfig } from '@capacitor/cli';

const server = (process.env.PFM_SERVER_URL ?? 'http://10.0.2.2:5173').replace(/\/+$/, '');

const config: CapacitorConfig = {
  appId: 'app.mali.finance',
  appName: 'مالي',
  // Shown only if the server can't be reached at start (cap requires a local folder).
  webDir: '../web/dist',
  server: {
    url: server,
    // Plain http only for a development server; production must be https.
    cleartext: server.startsWith('http://'),
    // The app never navigates to other sites inside the shell.
    allowNavigation: [],
  },
  // Never log plugin calls: the widget's link call carries the device token (Capacitor's default
  // logs every call's data in debug builds).
  loggingBehavior: 'none',
  android: { allowMixedContent: false },
  ios: { contentInset: 'automatic' },
};

export default config;
