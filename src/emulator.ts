import { APK_DISK_BYTES, MAX_APK_BYTES, formatApkDisk, readResultFile } from './fat16';

export type EmuStatus = 'idle' | 'starting' | 'booting' | 'error';

export interface EmulatorHooks {
  onStatus: (status: EmuStatus, detail: string) => void;
}

export const SNAPSHOT_META = {
  format: 2,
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
        // A small writable FAT16 disk carries APKs from the browser. It is
        // attached at boot so Android's IDE driver sees /dev/block/sda.
        hda: { buffer: new ArrayBuffer(APK_DISK_BYTES) },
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

  /**
   * The v86 Android-x86 image needs the VESA entry from the boot menu.
   * SeaBIOS and ISOLINUX can take over 20 seconds to show the menu, so wait
   * for the ISOLINUX text before sending keys instead of using a fixed delay.
   */
  private scheduleBootMenuKeys(): void {
    this.cancelBootMenuKeys();
    const started = Date.now();
    const waitForMenu = (): void => {
      if (!this.vm) {
        this.bootTimer = null;
        return;
      }
      let text = '';
      try {
        const screen = this.vm as unknown as { screen_adapter?: { get_text_screen?: () => string[] } };
        text = screen.screen_adapter?.get_text_screen?.().join('\n') ?? '';
      } catch {
        text = '';
      }
      const waited = Date.now() - started;
      if ((/ISOLINUX/i.test(text) && waited >= 1500) || waited >= 45_000) {
        this.bootTimer = null;
        this.sendScancodes([0xe0, 0x50, 0xe0, 0xd0]); // ArrowDown -> "Live CD - VESA mode"
        window.setTimeout(() => {
          if (this.vm) this.sendScancodes([0x1c, 0x9c]); // Enter
        }, 500);
        return;
      }
      this.bootTimer = window.setTimeout(waitForMenu, 250);
    };
    this.bootTimer = window.setTimeout(waitForMenu, 250);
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

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  /** The memory-backed hda disk. Android mounts it as /dev/block/sda. */
  private getApkDisk(): Uint8Array {
    const ide = this.vm?.v86?.cpu?.devices?.ide;
    const buffer = ide?.primary?.master?.buffer;
    let raw: ArrayBuffer | null = null;
    try {
      buffer?.get_buffer?.((value: ArrayBuffer) => {
        raw = value;
      });
    } catch {
      raw = null;
    }
    if (!raw || (raw as ArrayBuffer).byteLength !== APK_DISK_BYTES) {
      throw new Error('The APK disk is not ready. Restart the emulator and try again.');
    }
    return new Uint8Array(raw as ArrayBuffer);
  }

  private async readApkFile(file: File, onProgress: (fraction: number) => void): Promise<ArrayBuffer> {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Could not read the APK file.'));
      reader.onload = () => {
        if (!(reader.result instanceof ArrayBuffer)) {
          reject(new Error('Could not read the APK file.'));
          return;
        }
        resolve(reader.result);
      };
      reader.readAsArrayBuffer(file);
    });
  }

  private async sendKeys(codes: number[], spacing = 100): Promise<void> {
    if (!this.vm) return;
    await this.vm.keyboard_send_scancodes(codes, spacing);
  }

  /**
   * Android-x86's root console shares the keyboard with the Android UI, so
   * commands can be typed while the GUI is on screen. Send the keys slowly
   * and in short lines; the guest is slow and its line editor is small.
   */
  private async typeConsoleLine(text: string): Promise<void> {
    const chunks = text.match(/[\s\S]{1,16}/g) ?? [];
    for (const chunk of chunks) {
      this.vm?.keyboard_send_text(chunk);
      await this.sleep(70);
    }
    await this.sleep(300);
    await this.sendKeys([0x1c, 0x9c]); // Enter
    await this.sleep(450);
  }

  /**
   * Put an APK on the virtual FAT disk, mount it from the root console,
   * run Android's package manager, and read the result the guest writes back.
   */
  async installApk(
    file: File,
    onProgress: (message: string, fraction: number) => void,
  ): Promise<void> {
    if (!this.vm) throw new Error('Start the emulator before installing an APK.');
    if (file.size > MAX_APK_BYTES) {
      throw new Error(`APK files must be 60 MB or smaller. This file is ${(file.size / (1024 * 1024)).toFixed(1)} MB.`);
    }

    onProgress('Reading the APK file...', 0.02);
    const raw = await this.readApkFile(file, (fraction) => {
      onProgress('Reading the APK file...', 0.02 + fraction * 0.3);
    });
    const apk = new Uint8Array(raw);
    if (apk.byteLength < 4 || apk[0] !== 0x50 || apk[1] !== 0x4b) {
      throw new Error('That file is not a valid APK. Pick an .apk file.');
    }

    onProgress('Writing the APK to the virtual disk...', 0.36);
    formatApkDisk(this.getApkDisk(), apk);

    onProgress('Sending the APK to Android...', 0.42);
    // Alt+F1 gives the keyboard to the Android-x86 root console. Commands go
    // in short, separate lines; the guest writes its output to RESULT.TXT on
    // the same FAT disk, which the browser polls. Mount under /data/local
    // because the guest's root filesystem is read-only, and use umask=0000 so
    // Android's package manager can read the APK as the system user.
    await this.sendKeys([0x38, 0x3b, 0xbb, 0xb8]); // Alt+F1
    await this.sleep(700);
    try {
      await this.sendKeys([0x1d, 0x2e, 0xae, 0x9d]); // Ctrl+C: clear any old line
      await this.sleep(300);
      await this.sendKeys([0x1c, 0x9c]); // Enter
      await this.sleep(300);

      await this.typeConsoleLine('umount /data/local/usb 2>/dev/null; mkdir -p /data/local/usb');
      await this.typeConsoleLine('mount -t vfat -o umask=0000 /dev/block/sda /data/local/usb');
      await this.typeConsoleLine('echo MOUNTED > /data/local/usb/RESULT.TXT');

      let result = '';
      let mounted = false;
      const mountDeadline = Date.now() + 15_000;
      while (Date.now() < mountDeadline) {
        await this.sleep(300);
        const text = readResultFile(this.getApkDisk());
        if (text && text.includes('MOUNTED')) {
          mounted = true;
          result = text;
          break;
        }
      }
      if (!mounted) {
        throw new Error('Android could not mount the virtual disk. Restart the emulator and try again.');
      }

      onProgress('Mounted. Installing with Android (first installs can take a few minutes)...', 0.55);
      await this.typeConsoleLine(
        'pm install -r /data/local/usb/APP.APK >> /data/local/usb/RESULT.TXT 2>&1; echo EXIT:$? >> /data/local/usb/RESULT.TXT; sync',
      );

      let finished = false;
      // The first package install on a fresh boot can take several minutes
      // while Android scans and optimizes the APK under emulation.
      const deadline = Date.now() + 300_000;
      while (Date.now() < deadline) {
        await this.sleep(400);
        const text = readResultFile(this.getApkDisk());
        if (!text) continue;
        result = text;
        if (text.includes('EXIT:')) {
          finished = true;
          break;
        }
      }

      if (!finished) {
        throw new Error('The install timed out. Wait for Android to finish booting, then try again.');
      }
      const clean = result.replace(/\0/g, '').trim();
      if (!/EXIT:0\b/.test(clean) || /Failure \[/.test(clean)) {
        throw new Error(`Android did not install the APK: ${clean.slice(-300)}`);
      }
      onProgress('Installed. Opening Android...', 1);
    } finally {
      await this.sendKeys([0x38, 0x41, 0xc1, 0xb8]); // Alt+F7: back to Android UI
    }
  }
}
