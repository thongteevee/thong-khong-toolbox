# DESIGN.md — Thong Khong Toolbox

Read this before you build or change any UI. It applies to Claude, Gemini, Codex and any person working on the app. If code and this file disagree, the code in `src/Hub/Toolbox.xaml` and `ToolboxWindow.Theme.cs` is the source of truth; update this file in the same change.

## 1. Feel

- **Soft, rounded, calm.** Cards and controls have round corners; nothing is square or sharp. The user has asked for "more roundy" more than once.
- **Few words.** Short labels, no helper text that repeats the label, no "instructions & memory"-style subtitles. If a hint is needed, put it in a `ToolTip`.
- **One accent.** Most of the screen is neutral; the primary colour marks the one main action and the current selection.
- **Native Windows, but friendly.** Segoe UI and Segoe icon fonts, light theme, no stock grey Windows controls left unstyled.

## 2. Colour tokens

Every colour is a `DynamicResource` brush. **Never hard-code a hex colour in a control**; the theme swaps these brushes at runtime (`ApplyMikuTheme`). Add a new key to both palettes if you need a new colour.

The **Miku** theme (teal and pink) is the default; **Classic** (blue) is the alternative in Settings.

| Key | Miku (default) | Classic | Use |
|---|---|---|---|
| `WindowFill` | `#FFF4F9` | `#F3F6FA` | Window background |
| `SurfaceFill` | `#FFFBFD` | `#FFFFFF` | Cards, fields, buttons |
| `RailFill` | `#DEF4F0` | `#EAF0F7` | Left navigation rail |
| `HeaderFill` / `HeaderInk` | `#D8F2EE` / `#214F53` | `#17263E` / `#FFFFFF` | Header band |
| `Ink` | `#213E43` | `#17263E` | Main text |
| `Muted` | `#52696F` | `#52647D` | Captions, secondary text, icons |
| `Line` | `#EACDDD` | `#D8E2EF` | Card borders, dividers |
| `ControlLine` / `ControlHover` | `#DBADC3` / `#B62F74` | `#BFD1EF` / `#98B2D9` | Control borders, and on hover |
| `Accent` | `#007F83` | `#2256B4` | Links, focus, small highlights |
| `PrimaryFill` / `PrimaryInk` / `PrimaryLine` | `#BDEBE4` / `#164F54` / `#74BBB0` | `#2256B4` / `#FFFFFF` / `#2256B4` | Main button, selected day |
| `NavHover` / `NavSelected` / `NavInk` | `#E8F8F5` / `#BDEBE4` / `#0D6161` | `#EDF2FB` / `#DDE9FE` / `#1749A9` | Nav and chip hover / selected |
| `RowHover` | `#FCE6F0` | `#F0F5FC` | List row hover |
| `PinkAccent` | `#E8A2C4` | `#AD286A` | Decorative accents only |
| `ModeFill` | `#F8D3E5` | `#2D4566` | Mode badges |
| `DisabledFill` / `DisabledLine` | `#F1EBEF` / `#DCC8D4` | `#F0F3F7` / `#CAD3E0` | Disabled controls |
| `GripBrush`, `CheckRing` | `#5CA99F`, `#007F83` | `#849AB7`, `#6B81A1` | Splitter grip, check rings |

Text on a fill must stay readable (aim for WCAG AA, 4.5:1 for body text). Check both themes.

## 3. Type

Font: **Segoe UI**, base size **14**. Icons: **Segoe Fluent Icons, Segoe MDL2 Assets** (`NavGlyph` style), weight Normal.

| Role | Size / weight | Style key |
|---|---|---|
| Page title | 29 SemiBold | — |
| Section title | 18 SemiBold | `SectionTitle` |
| Week / item heading | 17 SemiBold | — |
| Body, buttons | 14 (buttons SemiBold) | default |
| Caption, notes | 13 `Muted` | `Caption` |
| Small labels, calendar headers | 12 | — |

Don't add new sizes without a reason; reuse these.

## 4. Shape and size

| Thing | Value |
|---|---|
| Buttons, fields, nav items, date picker | `CornerRadius` **10** |
| Cards (`Surface`) | **9–10**, 1px `Line` border |
| Pop-ups (calendar) | **14**, soft shadow (`DropShadowEffect` blur 16, depth 3, opacity 0.16) |
| Chips inside pop-ups | **8**; day buttons are **circles** |
| Pills / badges | fully round (radius = half the height) |
| Button height | `MinHeight` **36**; compact toolbar buttons **32** |
| Field height | `MinHeight` **34** (date picker 32 to sit beside toolbar buttons) |
| Button padding | `14,8`; compact `10,5` |
| Card padding | **14–15** |
| Gaps | 4, 8, 12 between controls; 12 between cards; 22 above a page title |

Controls in one row share one height. A field next to buttons must match their height and corner radius.

## 5. Components (reuse these; don't restyle per page)

- **Button** — the implicit style: `SurfaceFill`, `ControlLine` border, radius 10, SemiBold. Hover darkens the border; pressed fades to 0.78; disabled 0.55.
- **PrimaryButton** — the one main action in a group. At most one per card.
- **Navigation / RailNavigation** — rounded nav items; selected uses `NavSelected` + `NavInk`.
- **Surface** — every card. `Field` — limits a form column to `FieldMaxWidth`.
- **DatePicker** — implicit style: one rounded field, centred date, `&#xE787;` calendar icon, opens the `PickerCalendar` card. Use it for every date input.
- **Expander** — for optional or advanced settings (for example Google OAuth setup), closed by default.
- **Icons** — Segoe glyphs only (for example `&#xE72C;` refresh, `&#xE76B;`/`&#xE76C;` previous/next, `&#xE787;` calendar). No emoji in controls.

New control type? Write an implicit or keyed style next to the others in `Toolbox.xaml`, using the tokens above, and say so in this file.

## 6. Layout rules (learned from real bugs)

- **Let pages fill their width.** Don't make a page panel `HorizontalAlignment="Left"` and sized to its content: a `WrapPanel` inside it can wrap a button row during arrange, after the card height was measured, so buttons land on the row below. Use a star column with `MaxWidth` instead (see `SettingsPage`).
- **Test narrow and wide.** The window adapts at about 420px and when the nav rail collapses; check button rows wrap cleanly at both.
- **Windows text scaling** applies a `LayoutTransform`; layouts must survive 100–225% text size.
- **Nothing overlaps, nothing clips.** Long labels wrap or trim with a tooltip; never cut a word in half.
- **Hover, focus, pressed and disabled** states exist for everything clickable, and keyboard focus is visible.
- Read-only features stay visibly read-only (WinOpt has no cleanup buttons; see `AGENTS.md`).

## 7. AI Roundtable (web app)

Roundtable is HTML/CSS in `src/Features/Roundtable/App/public`, with its own dark theme and CSS variables (`--radius:16px; --radius-sm:10px`, pills `999px`). Same spirit: rounded, few words, one accent, every colour from a variable. Don't add helper lines under inputs; use `title` tooltips.

## 8. Checklist before you say a UI change is done

1. Uses tokens and shared styles only; no hex colours or one-off templates in pages.
2. Looks right in **both** Miku and Classic.
3. Checked at a narrow and a wide window, and nothing overlaps.
4. Hover, focus and disabled states work.
5. `Build.ps1` passes, plus the tests for that area.
6. You looked at it: a screenshot of the app, or an offscreen render of the XAML, before and after. Don't ask the user to check.
