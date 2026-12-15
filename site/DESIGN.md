---
version: alpha
name: Apple-design-analysis
analyzedBy: getdesign.md
source: "https://getdesign.md/apple/design-md"
description: A photography-first interface that turns marketing into a museum gallery. Edge-to-edge product tiles alternate light and dark canvases, framed by SF Pro Display headlines with negative letter-spacing and a single Action Blue (#0066cc) interactive color. UI chrome recedes so the product can speak — no decorative gradients, no shadows on chrome, only the one signature drop-shadow under product imagery resting on a surface.

colors:
  primary: "#0066cc"
  primary-focus: "#0071e3"
  primary-on-dark: "#2997ff"
  ink: "#1d1d1f"
  body: "#1d1d1f"
  body-on-dark: "#ffffff"
  body-muted: "#cccccc"
  ink-muted-80: "#333333"
  ink-muted-48: "#7a7a7a"
  divider-soft: "#f0f0f0"
  hairline: "#e0e0e0"
  canvas: "#ffffff"
  canvas-parchment: "#f5f5f7"
  surface-pearl: "#fafafc"
  surface-tile-1: "#272729"
  surface-tile-2: "#2a2a2c"
  surface-tile-3: "#252527"
  surface-black: "#000000"
  surface-chip-translucent: "#d2d2d7"
  on-primary: "#ffffff"
  on-dark: "#ffffff"

typography:
  hero-display: { fontFamily: "SF Pro Display, system-ui, -apple-system, sans-serif", fontSize: 56px, fontWeight: 600, lineHeight: 1.07, letterSpacing: -0.28px }
  display-lg: { fontFamily: "SF Pro Display, system-ui, -apple-system, sans-serif", fontSize: 40px, fontWeight: 600, lineHeight: 1.1, letterSpacing: 0 }
  display-md: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 34px, fontWeight: 600, lineHeight: 1.47, letterSpacing: -0.374px }
  lead: { fontFamily: "SF Pro Display, system-ui, -apple-system, sans-serif", fontSize: 28px, fontWeight: 400, lineHeight: 1.14, letterSpacing: 0.196px }
  lead-airy: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 24px, fontWeight: 300, lineHeight: 1.5, letterSpacing: 0 }
  tagline: { fontFamily: "SF Pro Display, system-ui, -apple-system, sans-serif", fontSize: 21px, fontWeight: 600, lineHeight: 1.19, letterSpacing: 0.231px }
  body-strong: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 17px, fontWeight: 600, lineHeight: 1.24, letterSpacing: -0.374px }
  body: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 17px, fontWeight: 400, lineHeight: 1.47, letterSpacing: -0.374px }
  dense-link: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 17px, fontWeight: 400, lineHeight: 2.41, letterSpacing: 0 }
  caption: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.43, letterSpacing: -0.224px }
  caption-strong: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 14px, fontWeight: 600, lineHeight: 1.29, letterSpacing: -0.224px }
  button-large: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 18px, fontWeight: 300, lineHeight: 1.0, letterSpacing: 0 }
  button-utility: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.29, letterSpacing: -0.224px }
  fine-print: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 12px, fontWeight: 400, lineHeight: 1.0, letterSpacing: -0.12px }
  micro-legal: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 10px, fontWeight: 400, lineHeight: 1.3, letterSpacing: -0.08px }
  nav-link: { fontFamily: "SF Pro Text, system-ui, -apple-system, sans-serif", fontSize: 12px, fontWeight: 400, lineHeight: 1.0, letterSpacing: -0.12px }

rounded: { none: 0px, xs: 5px, sm: 8px, md: 11px, lg: 18px, pill: 9999px, full: 9999px }

spacing: { xxs: 4px, xs: 8px, sm: 12px, md: 17px, lg: 24px, xl: 32px, xxl: 48px, section: 80px }

components:
  button-primary: { backgroundColor: "{colors.primary}", textColor: "{colors.on-primary}", typography: "{typography.body}", rounded: "{rounded.pill}", padding: 11px 22px }
  button-secondary-pill: { backgroundColor: "{colors.canvas}", textColor: "{colors.primary}", typography: "{typography.body}", rounded: "{rounded.pill}", padding: 11px 22px }
  button-dark-utility: { backgroundColor: "{colors.ink}", textColor: "{colors.on-dark}", typography: "{typography.button-utility}", rounded: "{rounded.sm}", padding: 8px 15px }
  button-pearl-capsule: { backgroundColor: "{colors.surface-pearl}", textColor: "{colors.ink-muted-80}", typography: "{typography.caption}", rounded: "{rounded.md}", padding: 8px 14px }
  button-store-hero: { backgroundColor: "{colors.primary}", textColor: "{colors.on-primary}", typography: "{typography.button-large}", rounded: "{rounded.pill}", padding: 14px 28px }
  button-icon-circular: { backgroundColor: "{colors.surface-chip-translucent}", textColor: "{colors.ink}", rounded: "{rounded.full}", size: 44px }
  text-link: { backgroundColor: transparent, textColor: "{colors.primary}", typography: "{typography.body}" }
  text-link-on-dark: { backgroundColor: transparent, textColor: "{colors.primary-on-dark}", typography: "{typography.body}" }
  global-nav: { backgroundColor: "{colors.surface-black}", textColor: "{colors.on-dark}", typography: "{typography.nav-link}", height: 44px }
  sub-nav-frosted: { backgroundColor: "{colors.canvas-parchment}", textColor: "{colors.ink}", typography: "{typography.tagline}", height: 52px }
  product-tile-light: { backgroundColor: "{colors.canvas}", textColor: "{colors.ink}", typography: "{typography.display-lg}", rounded: "{rounded.none}", padding: 80px }
  product-tile-parchment: { backgroundColor: "{colors.canvas-parchment}", textColor: "{colors.ink}", typography: "{typography.display-lg}", rounded: "{rounded.none}", padding: 80px }
  product-tile-dark: { backgroundColor: "{colors.surface-tile-1}", textColor: "{colors.on-dark}", typography: "{typography.display-lg}", rounded: "{rounded.none}", padding: 80px }
  product-tile-dark-2: { backgroundColor: "{colors.surface-tile-2}", textColor: "{colors.on-dark}", rounded: "{rounded.none}" }
  product-tile-dark-3: { backgroundColor: "{colors.surface-tile-3}", textColor: "{colors.on-dark}", rounded: "{rounded.none}" }
  store-utility-card: { backgroundColor: "{colors.canvas}", textColor: "{colors.ink}", typography: "{typography.body-strong}", rounded: "{rounded.lg}", padding: 24px }
  configurator-option-chip: { backgroundColor: "{colors.canvas}", textColor: "{colors.ink}", typography: "{typography.caption}", rounded: "{rounded.pill}", padding: 12px 16px }
  search-input: { backgroundColor: "{colors.canvas}", textColor: "{colors.ink}", typography: "{typography.body}", rounded: "{rounded.pill}", padding: 12px 20px, height: 44px }
  floating-sticky-bar: { backgroundColor: "{colors.canvas-parchment}", textColor: "{colors.ink}", typography: "{typography.body}", height: 64px, padding: 12px 32px }
  environment-quote-card: { backgroundColor: "{colors.surface-tile-1}", textColor: "{colors.on-dark}", typography: "{typography.display-lg}", rounded: "{rounded.none}", padding: 80px }
  footer: { backgroundColor: "{colors.canvas-parchment}", textColor: "{colors.ink-muted-80}", typography: "{typography.fine-print}", padding: 64px }
---

<!-- Third-party analysis by getdesign.md (https://getdesign.md/apple/design-md), not affiliated with Apple. Used here as the design reference for the Synapse project site only; the app follows docs/ui-style.md. Abridged from the source: the tables and component notes below keep what the site uses. -->

## Overview

A stack of edge-to-edge product "tiles" — alternating light and dark canvases, each centred on a hero headline, a one-line tagline, two small pill CTAs and a crisp product image. Nothing competes with the product. Density is low: each tile occupies roughly one viewport, with no borders, gradients or decorative frames. Elevation appears only when a product image rests on a surface (`rgba(0, 0, 0, 0.22) 3px 5px 30px`).

**Key characteristics**
- Photography-first; the UI recedes so the product can speak.
- Alternating full-bleed tiles: white or parchment ↔ near-black. The colour change is the section divider.
- One blue accent (`{colors.primary}` #0066cc; `{colors.primary-on-dark}` #2997ff on dark tiles) carries every interactive element.
- Two button grammars: small pill CTAs (`{rounded.pill}`) and compact utility rectangles (`{rounded.sm}`).
- Display headlines at weight 600 with negative tracking; body at 17px.
- Exactly one drop shadow, under product imagery.
- Two-row navigation: a thin black global nav and a frosted parchment sub-nav with a right-aligned primary CTA.
- Section rhythm: light hero → dark tile → light tile → dark tile → parchment footer.

## Colors

- **Action Blue** `#0066cc`: links and pill CTAs. **Focus Blue** `#0071e3`: focus ring. **Sky Link Blue** `#2997ff`: links on dark tiles.
- **Canvas** `#ffffff`, **Parchment** `#f5f5f7` (alternating light tiles, footer), **Pearl** `#fafafc` (secondary button fill).
- **Tiles** `#272729`, `#2a2a2c`, `#252527` (dark tiles, micro-steps apart); **Black** `#000000` (global nav, video).
- **Ink** `#1d1d1f` for all text on light; white on dark; **Body Muted** `#cccccc` for secondary copy on dark; **Ink Muted 48** `#7a7a7a` for fine print.
- **Hairline** `#e0e0e0` on utility cards. No decorative gradients.

## Typography

| Token | Size | Weight | Line height | Tracking | Use |
|---|---|---|---|---|---|
| hero-display | 56px | 600 | 1.07 | −0.28px | Hero headline |
| display-lg | 40px | 600 | 1.10 | 0 | Tile headlines |
| display-md | 34px | 600 | 1.47 | −0.374px | Section heads |
| lead | 28px | 400 | 1.14 | 0.196px | Tile subcopy |
| lead-airy | 24px | 300 | 1.5 | 0 | Airy lead paragraphs |
| tagline | 21px | 600 | 1.19 | 0.231px | Sub-tile tagline, sub-nav name |
| body-strong | 17px | 600 | 1.24 | −0.374px | Inline emphasis |
| body | 17px | 400 | 1.47 | −0.374px | Paragraphs |
| dense-link | 17px | 400 | 2.41 | 0 | Footer link columns |
| caption | 14px | 400 | 1.43 | −0.224px | Captions, button text |
| caption-strong | 14px | 600 | 1.29 | −0.224px | Emphasised captions |
| fine-print | 12px | 400 | 1.0 | −0.12px | Footnotes, footer |
| nav-link | 12px | 400 | 1.0 | −0.12px | Global nav |

Weights are 300 / 400 / 600 / 700; 500 is absent. Off Apple platforms, Inter is the closest substitute (tighten display tracking by about −0.01em).

## Layout

8px base; tokens 4 / 8 / 12 / 17 / 24 / 32 / 48 / 80. Tiles have 80px vertical padding and touch edge to edge. Text sections cap at about 980px; grids at 1440px. Utility card grids use 20–24px gutters. Every tile has at least 64px of air above its headline. The footer is the one deliberately dense area.

## Elevation & shapes

Flat tiles and chrome; 1px `rgba(0,0,0,.08)` on utility cards; backdrop blur on the sub-nav; one product shadow. Radii: 0 (tiles), 8px (utility buttons, inline images), 11px (pearl capsule), 18px (utility cards), pill (CTAs, chips, search).

## Components used on the site

- **global-nav**: black, 44px, 12px links, white text.
- **sub-nav-frosted**: parchment at 80% with blur, 52px; product name in tagline type on the left, links and a primary pill on the right.
- **button-primary**: blue pill, 17px, 11×22px; press state `scale(0.95)`; focus 2px `#0071e3`.
- **button-secondary-pill**: transparent, blue text and 1px blue border.
- **text-link** / **text-link-on-dark**: blue / sky blue, with a chevron.
- **product-tile-light / -parchment / -dark**: centred stack — name, display-lg headline, lead tagline, CTAs, then the image with the product shadow.
- **store-utility-card**: white, 1px hairline, 18px radius, 24px padding; 17px/600 title.
- **footer**: parchment; 12px fine print in muted ink; numbered footnotes for claims.

## Do's and don'ts

- Do keep one accent for every interactive element; alternate light and dark tiles instead of adding chrome; run body at 17px; use `scale(0.95)` on press; keep the shadow for product imagery only.
- Don't add a second accent, shadows on cards or text, decorative gradients, rounded full-bleed tiles, or body line height below 1.47.

## Responsive behaviour

Hero 56px → 40px at 1068px → 34px at 640px → 28px at 419px. Tiles stack to one column at 834px; vertical padding 80px → 48px on small phones. Utility grids 3 → 2 → 1 columns. Touch targets at least 44px.
