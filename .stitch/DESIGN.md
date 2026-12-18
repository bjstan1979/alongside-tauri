---
name: "并肩 Alongside — Editorial Ink & Paper Studio"
colors:
  background: "#f4f4f1"
  on-background: "#23262b"
  surface: "#fbfbf9"
  surface-bright: "#ffffff"
  surface-dim: "#ecece6"
  surface-container-lowest: "#ffffff"
  surface-container-low: "#f7f7f4"
  surface-container: "#efefe9"
  surface-container-high: "#e7e7e0"
  surface-container-highest: "#dfdfd7"
  on-surface: "#23262b"
  on-surface-variant: "#525860"
  outline: "#d6d7d0"
  outline-variant: "#e2e3dd"
  primary: "#2f5d73"
  on-primary: "#fbfbf9"
  primary-container: "#ebf1f4"
  on-primary-container: "#1f4152"
  secondary: "#4f775f"
  on-secondary: "#fbfbf9"
  secondary-container: "#e8efe9"
  on-secondary-container: "#2d4c39"
  tertiary: "#c44234"
  on-tertiary: "#ffffff"
  error: "#c44234"
  on-error: "#ffffff"
  error-container: "#fae8e6"
  on-error-container: "#8c2a20"
  surface-tint: "#2f5d73"
typography:
  display-lg:
    fontFamily: "Noto Serif SC"
    fontSize: "28px"
    fontWeight: "700"
    lineHeight: "1.35"
    letterSpacing: "-0.02em"
  headline-md:
    fontFamily: "Noto Serif SC"
    fontSize: "20px"
    fontWeight: "700"
    lineHeight: "1.42"
    letterSpacing: "-0.015em"
  title-sm:
    fontFamily: "Noto Sans SC"
    fontSize: "14.5px"
    fontWeight: "600"
    lineHeight: "1.4"
    letterSpacing: "0"
  body-base:
    fontFamily: "Noto Sans SC"
    fontSize: "15.5px"
    fontWeight: "400"
    lineHeight: "1.82"
    letterSpacing: "0"
  body-companion:
    fontFamily: "Noto Sans SC"
    fontSize: "15px"
    fontWeight: "400"
    lineHeight: "1.72"
    letterSpacing: "0"
  label-ui:
    fontFamily: "Noto Sans SC"
    fontSize: "13px"
    fontWeight: "500"
    lineHeight: "1.5"
    letterSpacing: "0"
  label-meta:
    fontFamily: "JetBrains Mono"
    fontSize: "11.5px"
    fontWeight: "500"
    lineHeight: "1.5"
    letterSpacing: "0.01em"
rounded:
  xs: "4px"
  sm: "6px"
  DEFAULT: "8px"
  md: "10px"
  lg: "12px"
  xl: "14px"
  full: "9999px"
spacing:
  unit: "4px"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
---

# Design System: 并肩 Alongside — Editorial Ink & Paper Studio

## 1. Visual Theme & Atmosphere
Alongside is a calm, tactile editorial workspace crafted for solo long-form writing, deep reading, and quiet AI companionship. Its atmosphere blends the precision of a modern commercial desktop studio (like Craft, Bear, and iA Writer) with the warmth of cotton archival paper (#FBFBF9) and deep mineral slate ink (#23262B). The workspace prioritizes generous breathing room, crisp 1px structural hairlines, restrained surface elevation, and effortless legibility over decorative noise.

In night mode, the studio transitions seamlessly to neutral charcoal slate (#17181B background, #222529 paper, #1C1F23 companion rail) with warm ivory ink (#ECEAE4) and muted coral-terracotta accents (#E4765F), avoiding harsh blue-light glare or muddy browns.

## 2. Color Palette & Roles
### Primary Foundation
- **Cotton Paper** (#FBFBF9) — Primary writing canvas, cards, and modal surfaces.
- **Studio Ground** (#F4F4F1) — Workspace background, input wells, and subtle canvas framing.
- **Quiet Margin Tint** (#F7F7F4) — Companion rail surface and secondary panel tone.
- **Pure Reading Sheet** (#FFFFFF) — Reference reader interior surface for crisp book/PDF legibility.
- **Hairline Stone** (#E2E3DD) — Primary 1px structural borders and column dividers.

### Accent & Interactive
- **Archival Indigo-Teal** (#2F5D73) — Primary CTAs, active tab indicators, focus rings, and links.
- **Mist Accent Wash** (#EBF1F4) — Soft hover fills, active chip backgrounds, and callout tints.
- **Mist Accent Border** (#B5CAD4) — Selected states, active borders, and reference quote frames.

### Typography & Text Hierarchy
- **Deep Graphite Ink** (#23262B) — Primary headings, body prose, and active labels.
- **Slate Charcoal** (#525860) — Secondary text, metadata, and quiet toolbar controls.
- **Muted Pebble** (#737982) — Timestamps, sync indicators, and placeholder copy.

### Functional States
- **Botanical Sage** (#3F7358) — Completion badges, insertions, and positive status pills.
- **Editorial Cinnabar** (#C44234) — Destructive confirmations, errors, and deletions.

## 3. Typography Rules
- **Display & Headings:** Noto Serif SC — Used strictly for note titles and major section headings to convey editorial voice, never negative letter-spacing on CJK headlines.
- **UI & Body:** PingFang SC / Noto Sans SC — Clean humanist sans-serif across toolbars, companion chat, drawers, and forms.
- **Metadata & Code:** JetBrains Mono / tabular numerals for timestamps, page numbers, revision IDs, and inline code.

## 4. Component Stylings
- **Buttons:** Subtly rounded corners (8px). Primary actions use solid Archival Indigo-Teal (#2F5D73) with Cotton Paper (#FBFBF9) text; secondary actions use Cotton Paper with 1px Hairline Stone borders; quiet icon buttons remain borderless until hover.
- **Cards & Containers:** Generously rounded corners (12px) for bookshelf tiles, welcome cards, and panels; 1px structural borders paired with whisper-soft ambient shadows (0 2px 8px rgba(35,38,43,0.06)).
- **Inputs & Composer:** 8px–14px rounded inputs with crisp 1px borders and subtle 3px focus halos in Mist Accent Wash.
- **Status Pills:** Compact pill-shaped badges (9999px) at 11px font size with subtle dot indicators, keeping lower visual weight than card titles.

## 5. Layout Principles
- **Two-Row Masthead:** Row 1 carries document title, sync state, and global actions; Row 2 centers quiet formatting, font scale, and page navigation separated by 1px hairlines (no dashed lines or heavy 2px rules).
- **Split Workspace:** Edge-to-edge two-column grid (Writing Canvas left, Companion Rail right) divided by a 1px hairline with a centered tactile drag grip. Narrow screens collapse cleanly into sticky dual tabs.
- **One Supplement Panel:** Right drawer shares one cohesive scale (13px body, 11.5px meta) across Materials, Tasks, and Inbox.

## 6. Anti-Patterns (Banned)
- No emojis anywhere in UI chrome or empty states.
- No AI purple/cyan neon glows, no multi-color gradients, no floating glassmorphism blurs on main surfaces.
- No pure black (#000000) backgrounds, no dashed wireframe dividers, no mismatched peach/salmon tints in light mode.
