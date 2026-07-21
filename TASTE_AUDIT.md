# 🎨 TASTE AUDIT — Image Helper v46

> **Auditor:** Hermes Agent (design-taste-frontend skill)
> **Date:** 2026-07-20
> **Scope:** UI/UX evaluation using the `design-taste-frontend` framework, adapted for internal dev-tool context
> **Context:** SillyTavern third-party extension — dark-themed settings panel for ComfyUI image generation

---

## Design Read

> *"Internal dev-tool settings panel for SillyTavern power users, with a Linear/Raycast-inspired dark workspace aesthetic, leaning toward custom CSS design tokens + Inter + FontAwesome icons + purple accent."*

Dial settings: `VARIANCE=3 | MOTION=2 | DENSITY=6`

---

## Bugs Found

### A. Runtime Bugs (verified via DOM inspection on live SillyTavern)

| # | Severity | Bug | Location | Cause |
|---|---|---|---|---|
| B1 | 🔴 | Nav "Nâng cao & Chẩn đoán" wraps to 2 lines (51px vs 40px) | `.ih46-nav-item` #5 | 146px label in 240px sidebar with `white-space: normal` |
| B2 | 🔴 | Form labels wrap on ComfyUI page — "Batch Size", "Positive bổ sung", "Negative bổ sung" (36px vs ~20px) | `.ih46-label` + `.ih46-label-hint` | Hint text has no `max-width`, overflows flex container |
| B3 | 🟡 | ComfyUI page scrolls 3.5x viewport (1504px scroll vs 428px client) | `ui/pages/comfyui.js` | 17 form groups + 3 cards in single page |
| B4 | 🟡 | Dialog too cramped on viewports <700px tall | `style.css` dialog sizing | 88vh minus 120px (header+footer) leaves 430px for content |

### B. Code-Level Issues

| # | Severity | Bug | Location |
|---|---|---|---|
| B5 | 🔴 | Missing `prefers-reduced-motion` fallback | `style.css` — dialog entrance animation |
| B6 | 🔴 | Missing `prefers-reduced-transparency` fallback | `style.css` — overlay `backdrop-filter: blur(4px)` |
| B7 | 🔴 | Missing `:active` tactile feedback on all interactive elements | `style.css` — all `.ih46-btn`, `.ih46-nav-item` |
| B8 | 🟡 | `setDirty()` auto-resets after 1500ms without verifying actual save | `ui/app-shell.js:140-153` |
| B9 | 🟡 | Missing skeleton loaders (generic spinner used for all loading states) | `style.css` `.ih46-spinner` |

### C. Taste Framework Violations

| # | Severity | Issue | Taste Rule |
|---|---|---|---|
| T1 | 🔴 | AI-purple accent (`#7c5bf0`) as default | 4.2 "The Lila Rule" |
| T2 | 🟡 | Inter as default font | 4.1 Typography — discouraged default |
| T3 | 🟡 | `text-transform: uppercase` on labels harms Vietnamese readability | 4.1 Typography |
| T4 | 🔴 | No `:active` tactile states | 4.5 Interactive UI States |
| T5 | 🔴 | No `prefers-reduced-motion` | 6.A Motion Safety |
| T6 | 🔴 | No `prefers-reduced-transparency` | 6.B Transparency Safety |

### D. UX Plan Known Issues (P2-04D — not yet fixed)

| # | Severity | Issue | Plan Ref |
|---|---|---|---|
| K1 | 🔴 | Gallery renders ALL images vertically | P2-04D.3 |
| K2 | 🟡 | Preflight card appears in Workflow page | P2-04D.2 |
| K3 | 🟡 | Characters page exposes too many technical fields | P2-04D.4 |
| K4 | 🟡 | Prompt page mixes connection + engine + template + Lorebook | P2-04D.5 |
| K5 | 🟡 | LoRA Manager iframe not yet removed | P2-04D.2 |

---

## Pre-Flight Checklist

| Check | Status |
|---|---|
| Design Read declared | ✅ |
| Dials set | ✅ |
| One color palette | ✅ |
| One corner-radius scale | ✅ |
| One icon family | ✅ |
| No Inter default | 🟡 |
| No AI-purple | 🔴 |
| No pure `#000`/`#fff` | ✅ |
| No `h-screen` | ✅ |
| No custom cursors | ✅ |
| Dark mode | ✅ |
| `prefers-reduced-motion` | 🔴 |
| `prefers-reduced-transparency` | 🔴 |
| Focus rings | ✅ |
| Button contrast | ✅ |
| `:active` tactile | 🔴 |
| No em-dashes | ✅ |
| No lorem ipsum | ✅ |

---

## Taste Scorecard

| Category | Score | Notes |
|---|---|---|
| Design Token Architecture | 9/10 | CSS custom properties cascade, well-organized |
| Typography | 6/10 | Inter default, uppercase labels hurt Vietnamese |
| Color | 5/10 | AI-purple accent, lacks personality |
| Motion & Accessibility | 3/10 | Missing `:active`, `prefers-reduced-*` |
| Interactive States | 5/10 | Spinner instead of skeleton, no tactile feedback |
| AI-Tell Avoidance | 7/10 | Inter + purple are the 2 biggest tells |
| Consistency | 9/10 | Token system is coherent throughout |
| **OVERALL** | **6.3/10** | Internal tool, but fixable to 8+ |

---

## Fixes Applied (2026-07-20)

### Round 1 — Taste & A11y
- [x] B1: Nav label "Nâng cao & Chẩn đoán" → "Nâng cao" + CSS truncation
- [x] B2: Hint text `max-width:180px` + overflow ellipsis
- [x] B4: Dialog `100vh` → `100dvh` (iOS Safari toolbar jank)
- [x] B5: `prefers-reduced-motion` media query
- [x] B6: `prefers-reduced-transparency` solid fallback
- [x] B7: `:active` tactile feedback (buttons `translateY(1px)`, nav `scale(0.98)`)
- [x] B8: `setDirty()` refactored — removed fake 1500ms timer, properly handles true/false
- [x] T3: `text-transform: uppercase` removed from `.ih46-label`, `.ih46-stat-label`, `.ih46-col-title`, `.ih46-table th`

### Round 2 — UX Plan
- [x] B3: ComfyUI params grouped into 3 collapsible disclosures: "Model & Pipeline", "Kích thước & Chất lượng", "Prompt bổ sung"
- [x] K2: Verified — Preflight already removed from Workflow page (was done previously)
- [x] K5: Verified — LoRA Manager iframe already removed (was done previously)

### Files changed
- `style.css`: +35 lines
- `ui/app-shell.js`: nav label + setDirty refactor
- `ui/pages/comfyui.js`: disclosure import + params restructured into 3 groups

### Verification
```
✅ ESLint app-shell.js   — 0 errors
✅ ESLint comfyui.js     — 0 errors
✅ node --check JS       — pass
✅ CSS braces balanced   — 404/404
✅ All 7 CSS rules       — present
```

---

## Remaining (for future sessions)

- [ ] B3: ComfyUI page content organization
- [ ] B4: Dialog height on small viewports
- [ ] B9: Skeleton loaders
- [ ] T1: Accent color (need user decision)
- [ ] K1-K5: P2-04D UX plan items
