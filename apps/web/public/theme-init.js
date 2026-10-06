/* global document */
// Apply the saved theme before first paint (dark-first; no light flash).
// A separate file (not an inline script) so the Content-Security-Policy can forbid inline scripts.
try {
  var t = JSON.parse(localStorage.getItem('pfm.theme'));
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch {
  // Storage unavailable (private mode): keep the default theme.
}
