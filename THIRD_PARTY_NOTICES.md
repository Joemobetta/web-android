# Third-party notices

This project uses or redistributes the following components:

- **v86** — x86 emulator and x86-to-WebAssembly JIT.
  Copyright (c) 2013-2026 Fabian Hemmer and contributors.
  BSD-2-Clause. Source: https://github.com/copy/v86
- **SeaBIOS** (`public/v86/seabios.bin`, downloaded at build time) — open-source x86 BIOS.
  LGPL-3.0. Source: https://www.seabios.org / https://github.com/coreboot/seabios
- **Bochs VGABIOS** (`public/v86/vgabios.bin`, downloaded at build time) — VGA BIOS used by v86.
  LGPL-2.1. Source: https://github.com/copy/v86 (bios directory) and https://github.com/bochs-emu/VGABIOS
- **Android-x86 4.4-r1** — Android port for x86 PCs. The ISO is not bundled in this repository; the app streams the public image at run time from a mirror. Source and licence information: https://www.android-x86.org/
- **Supabase JS** — MIT. https://github.com/supabase/supabase-js
- **Vite**, **TypeScript** — build tooling only; see their respective licences.

Android is a trademark of Google LLC. This project is independent and is not affiliated with or endorsed by Google.
