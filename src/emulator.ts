export type EmuStatus = 'idle' | 'starting' | 'booting' | 'error';

export interface EmulatorHooks {
  onStatus: (status: EmuStatus, detail: string) => void;
}

export const SNAPSHOT_META = {
  format: 1,
  core: 'v86-0.5.494',
  guest: 'android-x86-4.4-r1',
  memoryMb: 512,
  vgaMb: 64,
  iso: 'android-x86-4.4-r1.iso',
  isoSize: 359661568,
  encoding: 'raw',
} as const;

const MEMORY_BYTES = SNAPSHOT_META.memoryMb * 1024 * 1024;
const VGA_BYTES = SNAPSHOT_META.vgaMb * 1024 * 1024;

/**
 * Wraps v86 so the rest of the app can start, capture and restore a real
 * Android-x86 4.4 machine. The guest image stays read-only; a snapshot is a
 * complete copy of CPU registers, RAM, devices and the video buffer.
 */
export class AndroidEmulator {
  private vm: V86 | null = null;
  private bootTimer: number | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly isoUrl: string,
    private readonly hooks: EmulatorHooks,
  ) {
    if (import.meta.env.DEV) (window as unknown as { __droiddeckEmu?: AndroidEmulator }).__droiddeckEmu = this;
  }

  isStarted(): boolean {
    return this.vm !== null;
  }

  /** Start v86 and boot Android. With holdAtMenu=true, do not send the VESA menu keys (used before restore). */
  async start(holdAtMenu = false): Promise<void> {
    if (this.vm) return;
    if (!window.V86) {
      const message = 'The emulator core did not load. Reload the page and try again.';
      this.hooks.onStatus('error', message);
      throw new Error(message);
    }

    this.hooks.onStatus('starting', 'Loading the emulator core...');
    // v86 expects one <div> for text mode and one <canvas> for graphics mode.
    this.container.innerHTML = '<div></div><canvas></canvas>';

    try {
      const vm = new window.V86({
        wasm_path: '/v86/v86.wasm',
        bios: { url: '/v86/seabios.bin' },
        vga_bios: { url: '/v86/vgabios.bin' },
        memory_size: MEMORY_BYTES,
        vga_memory_size: VGA_BYTES,
        cdrom: {
          url: this.isoUrl,
          size: SNAPSHOT_META.isoSize,
          async: true,
          fixed_chunk_size: 1024 * 1024,
        },
        boot_order: 0x213, // CD-ROM, floppy, hard disk
        acpi: false,
        autostart: false,
        disable_speaker: true,
        disable_mouse: false,
        screen_container: this.container,
        log_level: 0,
      });
      this.vm = vm;

      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error('The emulator core did not respond in 30 seconds.')),
          30_000,
        );
        vm.add_listener('emulator-ready', () => {
          window.clearTimeout(timeout);
          resolve();
        });
      });

      await vm.run();
      if (!holdAtMenu) this.scheduleBootMenuKeys();
      this.hooks.onStatus(
        'booting',
        holdAtMenu ? 'Emulator ready for restore.' : 'Booting Android-x86 4.4 in VESA mode...',
      );
    } catch (error) {
      this.vm = null;
      const message = error instanceof Error ? error.message : String(error);
      this.hooks.onStatus('error', message);
      throw error;
    }
  }

  /** The v86 Android-x86 image needs the VESA entry from the boot menu. */
  private scheduleBootMenuKeys(): void {
    this.cancelBootMenuKeys();
    this.bootTimer = window.setTimeout(() => {
      this.bootTimer = null;
      this.sendScancodes([0xe0, 0x50, 0xe0, 0xd0]); // ArrowDown -> "Live CD - VESA mode"
      window.setTimeout(() => {
        if (this.vm) this.sendScancodes([0x1c, 0x9c]); // Enter
      }, 450);
    }, 9000);
  }

  cancelBootMenuKeys(): void {
    if (this.bootTimer !== null) {
      window.clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  async saveState(): Promise<ArrayBuffer> {
    if (!this.vm) throw new Error('Start the emulator before saving a state.');
    return await this.vm.save_state();
  }

  async restoreState(state: ArrayBuffer): Promise<void> {
    if (!this.vm) throw new Error('The emulator is not ready yet.');
    this.cancelBootMenuKeys();
    await this.vm.restore_state(state);
    if (!this.vm.is_running()) await this.vm.run();
  }

  private sendScancodes(codes: number[]): void {
    this.vm?.keyboard_send_scancodes(codes);
  }

  pressBack(): void {
    this.sendScancodes([0x01, 0x81]); // Esc: Android-x86 maps this to Back
  }

  pressHome(): void {
    this.sendScancodes([0xe0, 0x47, 0xe0, 0xc7]); // Home key
  }
}
