// Minimal typings for the parts of v86 used by the app.
declare class V86 {
  constructor(options: Record<string, unknown>);
  add_listener(event: string, listener: (...args: any[]) => void): void;
  remove_listener(event: string, listener: (...args: any[]) => void): void;
  run(): Promise<void>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
  restart(): void;
  restore_state(state: ArrayBuffer): Promise<void>;
  save_state(): Promise<ArrayBuffer>;
  keyboard_send_scancodes(codes: number[], delayMs?: number): Promise<void>;
  keyboard_send_text(text: string): void;
  is_running(): boolean;
  v86: any;
}

interface Window {
  V86: typeof V86;
}
