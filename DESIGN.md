---
name: Gina Fuchs Elite Fastpitch
description: Elite Glass, a phone-first coaching app in frosted glass with a stadium-volt spark
colors:
  stadium-volt: "#D5FF5F"
  volt-highlight: "#E1FF8C"
  obsidian: "#010101"
  infield-mist: "#DDE6EA"
  night-field: "#0B0F14"
  dusk-slate: "#4E6075"
  sky-blue: "#9AC0D6"
  ink-muted: "#3E4B5B"
  ink-soft: "#526071"
  chalk: "#F8FAFC"
  chalk-muted: "#CBD5E1"
  chalk-soft: "#94A3B8"
  card-light: "rgba(255, 255, 255, 0.86)"
  card-dark: "rgba(25, 32, 42, 0.92)"
  card-solid-dark: "#19202A"
  modal-dark: "#131820"
  line-light: "rgba(60, 60, 67, 0.12)"
  line-dark: "rgba(255, 255, 255, 0.09)"
typography:
  display:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.05
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.45
  label:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1.35
  input:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
rounded:
  control: "12px"
  tile: "14px"
  button: "16px"
  card: "18px"
  sheet: "24px"
  hero: "28px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.stadium-volt}"
    textColor: "{colors.obsidian}"
    rounded: "{rounded.button}"
    height: "52px"
    typography: "{typography.title}"
  button-icon-light:
    backgroundColor: "{colors.obsidian}"
    textColor: "{colors.stadium-volt}"
    rounded: "{rounded.pill}"
    size: "44px"
  button-pill-secondary:
    backgroundColor: "{colors.card-light}"
    textColor: "{colors.obsidian}"
    rounded: "{rounded.pill}"
    height: "44px"
    padding: "0 16px"
  card-light:
    backgroundColor: "{colors.card-light}"
    textColor: "{colors.obsidian}"
    rounded: "{rounded.card}"
    padding: "16px"
  card-dark:
    backgroundColor: "{colors.card-dark}"
    textColor: "{colors.chalk}"
    rounded: "{rounded.card}"
    padding: "16px"
  section-icon:
    backgroundColor: "{colors.obsidian}"
    textColor: "{colors.stadium-volt}"
    rounded: "{rounded.control}"
    size: "34px"
  input:
    backgroundColor: "{colors.card-light}"
    textColor: "{colors.obsidian}"
    rounded: "{rounded.control}"
    height: "44px"
    typography: "{typography.input}"
---

# Design System: Gina Fuchs Elite Fastpitch

## Overview

**Creative North Star: "Elite Glass"**

The app looks like a premium iPhone tool built for one coach: frosted glass panels floating over a soft field of mist (light) or night (dark), set in heavy Plus Jakarta Sans, with a single electric Stadium Volt spark marking what to tap next. It borrows Apple's Liquid Glass materials and HIG manners (pill controls, sheets, a floating bottom dock, 44px touch targets) so Gina never has to learn the interface, then makes it hers with black-and-volt team colors.

Density is phone-dense but calm. Screens stack sections, each led by a black rounded icon tile with a volt glyph, a bold title and a muted one-line subtitle, then a glass card. Cards are glassy and tactile: soft blur, a bright top highlight, a long diffuse shadow, and a quick press-down when tapped. Color stays almost monochrome so money states, the volt action and Dusk Slate hero cards read instantly.

Light and dark are equal citizens. Dark mode is not inverted light mode: it uses deeper glass, white hairlines and volt for accents that are black in light mode.

**Key Characteristics:**
- Frosted glass cards over a flat mist or night page
- One Stadium Volt action per screen; Obsidian is the brand's second color
- Plus Jakarta Sans, mostly 800 weight, tight negative tracking on titles
- Generous rounding: pills for controls, 16 to 28px for cards and sheets
- Touch-first: 44px targets, 16px inputs, press-scale feedback

## Colors

Near-monochrome glass with one loud brand accent and a cool slate supporting tone.

### Primary
- **Stadium Volt** (`stadium-volt`): the main action on a screen (Save, + Schedule, add buttons), the glyph inside black icon tiles, focus rings and selected states in dark mode, and the athlete avatar initials. In light mode it is a fill, never text on a light surface.
- **Volt Highlight** (`volt-highlight`): only the top stop of the primary button's vertical gradient, giving it a lit edge.

### Secondary
- **Obsidian** (`obsidian`): the brand's second color. Icon tiles, round action buttons, selected segments and focus rings in light mode, and primary text in light mode.
- **Dusk Slate** (`dusk-slate`): the deep blue-gray of hero cards (home greeting card, payments hero) and tinted borders and shadows in light mode.

### Tertiary
- **Sky Blue** (`sky-blue`): soft blue in glass mist gradients and quiet tints. Never a call to action.

### Neutral
- **Infield Mist** (`infield-mist`): light-mode page background and theme-color.
- **Night Field** (`night-field`): dark-mode page background.
- **Ink Muted / Ink Soft** (`ink-muted`, `ink-soft`): light-mode subtitles and helper text.
- **Chalk / Chalk Muted / Chalk Soft** (`chalk`, `chalk-muted`, `chalk-soft`): dark-mode text, subtitles and helper text.
- **Card Light / Card Dark** (`card-light`, `card-dark`): the glass card fills, exposed in code as `--ad-card` / `--card-white-bg` / `--card-solid`.
- **Card Solid Dark / Modal Dark** (`card-solid-dark`, `modal-dark`): solid dark surfaces for reduced transparency and modals.
- **Line Light / Line Dark** (`line-light`, `line-dark`): hairline dividers and card outlines (`--ad-line`).

### Named Rules
**The One Volt Rule.** Each screen has at most one volt-filled main action. Volt glyphs in icon tiles and volt accents in dark mode don't count; a second volt button does.

**The Theme Variable Rule.** Surfaces and text use the theme variables (`--ad-card`, `--ad-line`, `--ad-label`, `--card-white-bg`, `--text-muted`, `--glass-*`), never a hard-coded white, so light, dark, high-contrast and reduced-transparency all work.

**The No Volt Text on Light Rule.** Volt text is unreadable on mist or white. On light surfaces volt appears only as a fill behind Obsidian text or as a glyph on an Obsidian tile.

## Typography

**Display Font:** Plus Jakarta Sans (with system-ui, sans-serif)
**Body Font:** Plus Jakarta Sans

**Character:** One geometric sans carries everything, weighted heavy. 800 is the house weight for titles, buttons and numbers; 600 to 700 for body and labels. Tight negative tracking on large sizes makes headings feel athletic and compact.

### Hierarchy
- **Display** (800, 32px, 1.05, -0.03em): hero numbers and page-hero titles such as the payments total.
- **Headline** (800, 24 to 26px, 1.1, -0.02em): greeting, athlete name, sheet titles.
- **Title** (800, 17 to 20px, -0.01em): section titles ("Today's Schedule") and primary button labels (16px).
- **Body** (600, 14 to 15px, 1.45): card content and list rows.
- **Label** (700, 12 to 13px): subtitles under section titles, chips, meta lines. 13px is the most common size in the app.
- **Input** (16px minimum on touch devices): every input, textarea and select.

### Named Rules
**The 16px Input Rule.** Inputs, textareas and selects render at 16px or larger on touch devices so iPhone never zooms. Enforced by the `@media (pointer: coarse), (max-width: 1024px)` rule; never override it with a smaller inline size.

**The Heavy Voice Rule.** Titles, buttons and money figures use 800. Don't introduce light (300) or thin weights, and don't add a second typeface.

## Layout

Phone first (402×874 reference), single column, sections stacked with 16 to 24px between them and thin hairline separators. Each section: icon tile + title + subtitle row, optional right-aligned text link ("All ›", "Full Calendar ›"), then a glass card. Content sits in a 16 to 24px side gutter. Horizontal scrollers (the week strip) bleed to the edge.

Navigation on phones is a floating glass dock at the bottom (Home, Notes, Athletes) beside two round 58px glass buttons (search, menu). The menu opens a drawer for the other pages. Sheets slide up from the bottom with a sticky header and cap at 90% of the visible height.

Desktop (1366×900) adds page heroes (`renderPageHeroDesktop`) and wider card grids but keeps the same cards and controls. Spacing steps are 4, 8, 12, 16, 20 and 24px.

## Elevation & Depth

Depth comes from layered glass: a translucent gradient fill, 28 to 36px backdrop blur with boosted saturation, a 1px bright border, an inset specular highlight on the top edge, and a long soft drop shadow. Modals switch to solid surfaces over a blurred dim backdrop. When the user prefers reduced transparency, every glass surface becomes solid (white or `card-solid-dark`).

### Shadow Vocabulary
- **Glass card** (`var(--glass-specular), var(--glass-shadow)`): every card, mist card and hero.
- **Dock** (`var(--glass-specular), 0 16px 42px rgba(1,1,1,0.16)`): the floating bottom nav and round pills.
- **Modal** (`0 24px 60px rgba(15,23,42,0.24), 0 4px 16px rgba(15,23,42,0.08)`; dark `0 28px 68px rgba(0,0,0,0.72)`): sheets and dialogs.
- **Volt glow** (`inset 0 1px 0 rgba(255,255,255,0.7), 0 8px 22px rgba(150,200,30,0.28)`): the primary volt button only.

### Named Rules
**The Glass Over Flat Rule.** Glass sits on a flat page color. Don't stack glass on glass more than one level deep, except the dock, which floats over content.

## Shapes

Soft and rounded everywhere, no sharp corners. Controls and chips are full pills (9999px). Small tiles 12 to 14px, buttons 16px, cards 18px, sheets 24px, hero cards 28px. Avatars and round action buttons are circles. Borders are 1px hairlines; the glass border is bright white in light mode and translucent white in dark mode.

## Components

### Buttons
- **Primary:** Stadium Volt vertical gradient (Volt Highlight to Stadium Volt), Obsidian 16px/800 label, 16px radius, 52px tall full-width in sheets (pill-sized inline, e.g. "+ Schedule"), volt glow shadow. Press: scale(0.98) and slight darken.
- **Round action:** 34 to 44px Obsidian circle with a volt glyph (light); translucent volt circle with volt glyph (dark). Press: scale(0.92).
- **Secondary pill:** glass card fill, 1px line ring, Obsidian/Chalk 15px/800 label, 44px tall on touch (Back, Edit).
- **Focus:** 2px Obsidian outline, 2px offset (light); volt outline (dark).
- **Motion:** 180ms transform with cubic-bezier(0.22, 1, 0.36, 1); 120ms for presses. All motion collapses under prefers-reduced-motion.

### Chips
- **Style:** pills with a soft translucent fill and 12 to 13px/700 labels (tags, counts, "NOT SIGNED IN" status badge).
- **State:** selected segments flip to Obsidian with volt glyph (light) or volt with Obsidian glyph (dark).

### Cards / Containers
- **Corner Style:** 18px (cards), 28px (heroes).
- **Background:** glass card fill (`--card-solid` / `--glass-bg`); Dusk Slate gradient for hero cards with white text.
- **Shadow Strategy:** Glass card shadow (see Elevation).
- **Border:** 1px glass border.
- **Internal Padding:** 16px, 14 to 20px for heroes.

### Inputs / Fields
- **Style:** glass or solid surface, 1px line, 12px radius, 44px minimum height, 16px text.
- **Focus:** 2px Obsidian (light) or volt (dark) outline.

### Navigation
- **Phone:** floating glass dock with icon over 12px/700 label; the active tab gets a raised glass capsule and, in dark mode, volt icon and label. Search and menu are separate 58px round glass buttons.
- **Page heroes:** icon (matching the nav icon), title and one-line description from `PAGE_HERO_META`, plus one live status line.

### Section Header (signature)
A 34px Obsidian rounded tile with a volt line icon, then a 20px/800 title and a 13px muted subtitle, with an optional right-aligned "All ›" text link (Obsidian in light, volt in dark). This is the app's most repeated pattern; new sections use it.

## Do's and Don'ts

### Do:
- **Do** keep one Stadium Volt main action per screen.
- **Do** use the theme variables for every surface and text color, and check light and dark mode.
- **Do** make every tap target at least 44px and every input at least 16px on phones.
- **Do** lead new sections with the Section Header pattern.
- **Do** honor prefers-reduced-motion, prefers-reduced-transparency and prefers-contrast; the CSS already has hooks for all three.

### Don't:
- **Don't** hard-code white card backgrounds or black text.
- **Don't** put volt text on light surfaces.
- **Don't** add a second typeface or light font weights.
- **Don't** use sharp corners or square buttons.
- **Don't** add inputs with inline font sizes under 16px or inside scaled containers.
