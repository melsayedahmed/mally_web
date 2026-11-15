# Mally «مالي» — logo kit (Direction A · Mint)

Hand this folder to Claude Code. Everything is final-format: SVG for the web, PNG/ICO for icons.

## Files

### svg/
| File | Use |
|---|---|
| `mally-symbol.svg` | Main symbol: white «م» on the brand rounded square. App icon, avatars, loaders. |
| `mally-mark-brand.svg` | Symbol without container, brand green (#0a8168). On light backgrounds. |
| `mally-mark-ink.svg` | Symbol without container, ink (#14171c). One-colour use. |
| `mally-mark-white.svg` | Symbol without container, white. On dark or on brand green. |
| `mally-icon-maskable.svg` | Full-bleed square, symbol inside the 80% safe zone (PWA maskable). |
| `mally-icon-ios.svg` | Full-bleed square for iOS (the system applies the rounded mask). |
| `favicon.svg` | Thicker strokes, tuned for 16–32 px. |
| `mally-lockup-ar-light.svg` / `-ar-dark.svg` | Arabic-first lockup (symbol on the right, «مالي» + Mally). Use in RTL UI. |
| `mally-lockup-en-light.svg` / `-en-dark.svg` | English lockup (symbol on the left, Mally + «مالي»). Use in LTR UI. |

> The lockups contain live text set in **Cairo 800/700**. They render correctly anywhere the Cairo font is loaded (the app already loads it). For use outside the app (email, docs), convert the text to outlines first or export a PNG.

### png/
`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon-180.png`, `favicon-16.png`, `favicon-32.png`, `favicon-48.png`, `favicon.ico` (16/32/48).

## Wiring (suggested)

```html
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon-180.png">
<meta name="theme-color" content="#0b0d10" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)">
```

```json
"icons": [
  { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
  { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" },
  { "src": "/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
]
```

## Colour tokens (Direction A)

```css
:root {
  --brand-50:#ecfdf7; --brand-100:#d1f8ea; --brand-300:#6ddfbd; --brand-400:#34c79f;
  --brand-500:#13ab86; --brand-600:#0a8168; /* primary — white text passes AA (4.82:1) */
  --brand-700:#0c6e59; --brand-900:#0e483d;
  --bg-dark:#0b0d10; --card-dark:#14171c; --line-dark:#262b33; --bg-light:#f6f7f9;
}
```

Note: primary moves from the old `#0b8a6d` to `#0a8168` — white text on the old value fails WCAG AA (4.31:1).

## Rules
- Clear space around the symbol: at least ¼ of its width on every side.
- Minimum size: symbol 16 px (use `favicon.svg` below 48 px); lockup 120 px wide.
- Don't recolour the symbol outside brand green / ink / white, stretch it, add effects, or rotate it.
- Don't put it next to or inside any bank or payment-brand logo.
