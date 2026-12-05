# Axolotl / Modrinth source

Source: https://github.com/Axolotl-Launcher/Axolotl
Revision: dae3f4cf9e7665e3ae8f65f729215338446e213e (2026-11-15)

Copyright Rinth, Inc. and original contributors. Axolotl modifications Copyright © 2026 Garbage Human Studio, developed by Mystic Stars. GPL-3.0-only; see `src/licenses/Axolotl-GPL-3.0.txt`, `src/licenses/Axolotl-COPYING.md` and the Modrinth copying notices next to them (the About card of the console shows them).

Copied **unchanged** (SHA-256 follows each path; `test/desktop.test.js` verifies them):

    buttons/Button.vue         a4604b6056b662eec172661ea6e8b74555bbd84303cb5772ead1a43c323c1d44
    buttons/ButtonFrame.vue    174df79e7c842af8d6dcfc23bc36faa7809b8626907eab3a53e54b065b6fe379
    buttons/IconButton.vue     bf6908c660b70c02a7eac2c68018e8e61c6e87ce6d1287273b75cacd472d2a0f
    buttons/types.ts           bf9be8e684d208cfc27f96984e69ef3d25d3039a9ce10a0c20308fdd8d403737
    icons/check-circle.svg     1e990a5e0ed19895c73717457ea3662f7f4b894dc604429fd3a6c2a0915eca33
    icons/clock.svg            9a6b4a1fffa979d1f0dde15fcc19b3d3e356e701383673a6942291a479107c5a
    icons/log-out.svg          89e77fd1c02b4a67f7d687444edcd41ed639006eef587cec3734324bc0adbcd6
    icons/maximize.svg         0711169a48cfd1ca3012529d27a09ad6445de2e534e8a9c654ff572949ef01f0
    icons/minimize.svg         98e83e7a94374386c187f7ba611662ebd56b32267a3bff41947b7dd37adb55b7
    icons/monitor-smartphone.svg 64faaccdb64978326a7b5ecfda8c53156269549c6a7b724265d6a442f7176173
    icons/refresh-cw.svg       b0836e2d489760c8bf7a1d5357bd39a1eebdf3e6514db42454f142009b7e36e1
    icons/restore.svg          a9673e610bb645e937fc888c846ce24efa7a126d91bfd5b5db489ac4bffc05fd
    icons/triangle-alert.svg   9ad4259439148a90a00dd09ac4678f22ddf2be04347d70162029b24849d59036
    icons/x.svg                0b984a3a97396450288d14afa1b703f37788ba623a463677744a8fcd75715cc9
    home-widget.css            a0ff9f95322996f2c2ae2237fa45cbb11a6372ad876bc643a7f480d8e79aabdb

- `buttons/` is `packages/ui/src/components/base/buttons/`.
- `icons/` is a selection from `packages/assets/icons/`. No Modrinth or Axolotl brand mark is included; the NeoLuna logo in `src/assets/logo.svg` is this project's own.
- `home-widget.css` is `apps/app-frontend/src/components/home/home-widget.css`.

Adapted (the source structure is kept, the content is NeoLuna's):

- `WindowControls.vue` is `apps/app-frontend/src/components/ui/WindowControls.vue`: the minimize, maximize/restore and close buttons of a window without a native frame, and the reading of the maximized state after a resize. Axolotl's settings and feature flags have no counterpart here; the main window is frameless everywhere.
- `HomeLaunchCard.vue` carries the stage grid and the glow CSS of `apps/app-frontend/src/components/home/HomeLaunchCard.vue`. The game launch state, accounts and instance queries are replaced by the console status and its slots.
- `src-tauri/src/shell.rs` builds the main window the way `apps/app/src/lightweight_mode.rs` builds its own: frameless (`decorations(false)`), and the title bar drawn by the page, with the top bar and the brand as its drag region.
- `src-tauri/src/tray.rs` is the tray of `apps/app/src/lightweight_mode.rs`: `TrayIconBuilder::with_id`, the menu rebuilt through a generation counter and a 50 ms debounce, and a left click that restores the window. Minecraft instances are gone; a hidden main window is shown instead of recreated.
- `src-tauri/src/main.rs` registers `tauri-plugin-single-instance` the way `apps/app/src/main.rs` does, with the four-second fallback that shows a window whose page has not reported itself. `src-tauri/src/window_state.rs` keeps the rule of `tauri-plugin-window-state`, that only POSITION, SIZE and MAXIMIZED may be saved for a window that starts hidden, without the plugin, which writes under the user's profile.

Because of these files, `desktop/` is distributed under GPL-3.0-only.

The console's own icons (`src/console/icons.ts`) are Lucide v0.469.0, ISC; see `src/licenses/Lucide-LICENSE.txt`. The console pages (`src/console/`, the console layout of `src/App.vue`) are this project's own Vue code: the web console's source is not used or read, only its running pages were looked at for the sections, labels and measurements.
