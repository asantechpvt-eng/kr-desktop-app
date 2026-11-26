# icons/

## Placeholder icon — replace before the first real release

`icon.png` (512x512), `128x128.png`, `32x32.png` and `icon.ico` in this
folder are **placeholder artwork** generated locally: a plain amber square
(KKR brand `#b45309`) with "KKR / DESKTOP POS" text. They exist only so
`tauri.conf.json` (`bundle.icon`, NSIS `installerIcon`) points at real,
valid files and `cargo tauri build` does not fail on a missing icon.

## What is needed

- One **512x512 PNG** of the real KKR logo (transparent background
  preferred), to replace `icon.png`.
- Regenerate the rest from it before packaging:
  - `128x128.png` and `32x32.png` (downscaled copies of the same PNG)
  - `icon.ico` — a Windows icon containing 16/32/48/64/128/256px sizes
    (Tauri's `cargo tauri icon` command does all of this from one PNG:
    `cargo tauri icon path/to/logo-512.png`).

## Do NOT

- Do not ship the placeholder to the owner as the final app icon — it is
  visibly a placeholder.
- Do not delete these files without replacing them: Tauri's bundler fails
  when a path listed in `bundle.icon` is missing.
