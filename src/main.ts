import './style.css';
import type { User } from '@supabase/supabase-js';
import { AndroidEmulator, SNAPSHOT_META, type EmuStatus } from './emulator';
import { supabase, supabaseConfigured } from './supabase';
import {
  QUOTA_BYTES,
  deleteCloudState,
  downloadSnapshotBlob,
  formatBytes,
  isCompatible,
  listCloudStates,
  uploadSnapshot,
  type SnapshotRow,
} from './snapshots';
import {
  deleteLocalState,
  getAllLocalStates,
  getLocalState,
  putLocalState,
  type LocalState,
} from './localdb';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

const screenContainer = byId<HTMLDivElement>('screen-container');
const overlay = byId<HTMLDivElement>('screen-overlay');
const overlayKicker = byId<HTMLParagraphElement>('overlay-kicker');
const overlayTitle = byId<HTMLHeadingElement>('overlay-title');
const overlayText = byId<HTMLParagraphElement>('overlay-text');
const overlaySpinner = byId<HTMLDivElement>('overlay-spinner');
const overlayBtn = byId<HTMLButtonElement>('overlay-btn');
const statusDot = byId<HTMLSpanElement>('status-dot');
const statusText = byId<HTMLSpanElement>('status-text');
const backBtn = byId<HTMLButtonElement>('back-btn');
const homeBtn = byId<HTMLButtonElement>('home-btn');
const toastEl = byId<HTMLDivElement>('toast');
const accountBody = byId<HTMLDivElement>('account-body');
const saveNameInput = byId<HTMLInputElement>('save-name');
const saveBtn = byId<HTMLButtonElement>('save-btn');
const saveNote = byId<HTMLParagraphElement>('save-note');
const accountStatesBlock = byId<HTMLDivElement>('account-states-block');
const restoreLatestBtn = byId<HTMLButtonElement>('restore-latest-btn');
const accountUsageText = byId<HTMLSpanElement>('account-usage-text');
const accountUsageBar = byId<HTMLDivElement>('account-usage-bar');
const cloudStatesEl = byId<HTMLDivElement>('cloud-states');
const localStatesEl = byId<HTMLDivElement>('local-states');
const apkInput = byId<HTMLInputElement>('apk-input');
const apkBtn = byId<HTMLButtonElement>('apk-btn');
const apkFile = byId<HTMLSpanElement>('apk-file');
const apkProgress = byId<HTMLDivElement>('apk-progress');
const apkBar = byId<HTMLDivElement>('apk-bar');
const apkStatus = byId<HTMLParagraphElement>('apk-status');
const apkNote = byId<HTMLParagraphElement>('apk-note');

const isoUrl = import.meta.env.VITE_ISO_URL?.trim() || '/android-x86.iso';

let user: User | null = null;
let localStates: LocalState[] = [];
let cloudStates: SnapshotRow[] = [];
let cloudLoading = false;
let authMode: 'signin' | 'signup' = 'signin';
let pendingEmail: string | null = null;
let codeNotice = '';
let resendUntil = 0;
let resendTicker: number | null = null;
let saving = false;
let restoring = false;
let installing = false;
let starting = false;
let startPromise: Promise<void> | null = null;
let emuStarted = false;
let toastTimer: number | null = null;

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function errText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function showToast(message: string, kind: 'ok' | 'error' = 'ok'): void {
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.dataset.kind = kind;
  toastEl.classList.add('is-show');
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-show'), 6500);
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function defaultStateName(): string {
  return `Session ${new Date().toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

/* ----------------------------- Overlay ----------------------------- */

interface OverlayOptions {
  kicker: string;
  title: string;
  text: string;
  busy?: boolean;
  buttonLabel?: string;
}

function showOverlay(options: OverlayOptions): void {
  overlayKicker.textContent = options.kicker;
  overlayTitle.textContent = options.title;
  overlayText.textContent = options.text;
  overlaySpinner.hidden = !options.busy;
  if (options.buttonLabel) {
    overlayBtn.hidden = false;
    overlayBtn.disabled = false;
    overlayBtn.textContent = options.buttonLabel;
  } else {
    overlayBtn.hidden = true;
  }
  overlay.classList.remove('is-hidden');
}

function updateOverlayText(text: string): void {
  overlayText.textContent = text;
  overlay.classList.remove('is-hidden');
}

function hideOverlay(): void {
  overlay.classList.add('is-hidden');
}

const IDLE_OVERLAY: OverlayOptions = {
  kicker: 'REAL ANDROID-X86 EMULATION',
  title: 'Android, right in your browser.',
  text: 'A real Android-x86 4.4 machine runs inside this tab using the v86 core. The 343 MB image streams as needed, so the first boot takes a few minutes. Works best in desktop Chrome or Edge.',
  buttonLabel: 'Start Android',
};

/* ----------------------------- Emulator ----------------------------- */

function setStatus(next: EmuStatus, text: string): void {
  statusDot.dataset.status = next;
  statusText.textContent = text;
}

const emulator = new AndroidEmulator(screenContainer, isoUrl, {
  onStatus(next, detail) {
    emuStarted = emulator.isStarted();
    if (next === 'starting') {
      setStatus('starting', 'Starting the emulator...');
      if (!restoring) {
        showOverlay({
          kicker: 'STARTING EMULATOR',
          title: 'Waking up Android',
          text: detail,
          busy: true,
        });
      }
    } else if (next === 'booting') {
      setStatus('booting', 'Booting Android 4.4 via VESA. First boot can take a few minutes.');
      if (!restoring) hideOverlay();
    } else if (next === 'error') {
      setStatus('error', 'The emulator did not start.');
      showOverlay({
        kicker: 'START FAILED',
        title: 'The emulator did not start',
        text: detail,
        buttonLabel: 'Try again',
      });
    }
    refreshSaveControls();
  },
});

async function startEmulator(holdAtMenu = false): Promise<void> {
  if (emulator.isStarted()) return;
  if (!startPromise) {
    starting = true;
    startPromise = emulator
      .start(holdAtMenu)
      .finally(() => {
        starting = false;
        startPromise = null;
        emuStarted = emulator.isStarted();
        refreshSaveControls();
      });
  }
  // A restore may join an in-flight start; it must not send boot-menu keys.
  if (holdAtMenu) emulator.cancelBootMenuKeys();
  await startPromise;
}

overlayBtn.addEventListener('click', () => {
  if (emuStarted || starting) return;
  void startEmulator(false).catch((error) => {
    if (statusDot.dataset.status !== 'error') {
      setStatus('error', 'The emulator did not start.');
      showOverlay({
        kicker: 'START FAILED',
        title: 'The emulator did not start',
        text: errText(error),
        buttonLabel: 'Try again',
      });
    }
  });
});

backBtn.addEventListener('click', () => emulator.pressBack());
homeBtn.addEventListener('click', () => emulator.pressHome());

/* ----------------------------- APK install ----------------------------- */

function setApkProgress(message: string, fraction: number): void {
  apkProgress.hidden = false;
  apkBar.classList.remove('is-error', 'is-done');
  apkBar.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
  apkStatus.textContent = message;
  apkStatus.dataset.kind = 'info';
}

function refreshInstallControls(): void {
  const locked = !emuStarted || installing || saving || restoring;
  apkBtn.disabled = locked;
  if (!installing) {
    apkBtn.textContent = 'Choose APK';
    apkNote.textContent = emuStarted
      ? 'APKs must support Android 4.4. The guest has no network card.'
      : 'Start the emulator to enable APK installs.';
  }
}

async function handleInstallApk(file: File): Promise<void> {
  if (!emuStarted || installing || saving || restoring) {
    showToast('Start the emulator and wait until it is ready before installing an APK.', 'error');
    return;
  }
  if (!file.name.toLowerCase().endsWith('.apk')) {
    showToast('Pick an .apk file.', 'error');
    return;
  }

  installing = true;
  apkFile.textContent = `${file.name} (${formatBytes(file.size)})`;
  apkBtn.textContent = 'Installing...';
  apkNote.textContent = 'Keep this tab open while Android installs the APK.';
  setApkProgress('Reading the APK file...', 0.02);
  refreshSaveControls();
  try {
    await emulator.installApk(file, (message, fraction) => {
      setApkProgress(message, fraction);
    });
    setApkProgress(`Installed "${file.name}". Open Android's app list to run it.`, 1);
    apkBar.classList.add('is-done');
    showToast(`Installed "${file.name}".`);
  } catch (error) {
    setApkProgress(`Install failed: ${errText(error)}`, 1);
    apkBar.classList.add('is-error');
    showToast(`APK install failed: ${errText(error)}`, 'error');
  } finally {
    installing = false;
    refreshSaveControls();
  }
}

apkBtn.addEventListener('click', () => {
  if (!apkBtn.disabled) apkInput.click();
});

apkInput.addEventListener('change', () => {
  const file = apkInput.files?.[0] ?? null;
  apkInput.value = '';
  if (file) void handleInstallApk(file);
});

function defaultSaveHint(): string {
  if (!emuStarted) return 'Start the emulator to enable saving.';
  if (user) return 'Saves in this browser and uploads to your account.';
  return 'Saves in this browser. Sign in to store states in your account.';
}

function refreshSaveControls(): void {
  const locked = !emuStarted || saving || restoring || installing;
  saveBtn.disabled = locked;
  saveNameInput.disabled = locked;
  if (!saving && !restoring) saveNote.textContent = defaultSaveHint();
  refreshInstallControls();
}

/* ----------------------------- Local save states ----------------------------- */

function stateItemHtml(options: {
  id: string;
  kind: 'local' | 'cloud';
  name: string;
  createdAt: string;
  size: number;
  latest?: boolean;
  incompatible?: boolean;
  busyId?: string | null;
}): string {
  const badges = [
    options.latest ? '<span class="badge">Latest</span>' : '',
    options.incompatible ? '<span class="badge warn">Other version</span>' : '',
  ].join('');
  return `<div class="state-item${options.busyId === options.id ? ' is-busy' : ''}">
    <div class="state-main">
      <div class="state-title">${esc(options.name)} ${badges}</div>
      <div class="state-sub">${esc(formatWhen(options.createdAt))} · ${esc(formatBytes(options.size))}</div>
    </div>
    <div class="state-actions">
      <button class="btn tiny" type="button" data-action="restore" data-kind="${options.kind}" data-id="${esc(options.id)}"${options.incompatible ? ' disabled' : ''}>Restore</button>
      <button class="icon-btn" type="button" data-action="delete" data-kind="${options.kind}" data-id="${esc(options.id)}" aria-label="Delete ${esc(options.name)}" title="Delete">×</button>
    </div>
  </div>`;
}

function renderLocalStates(): void {
  if (localStates.length === 0) {
    localStatesEl.innerHTML = '<div class="empty">No browser saves yet. Saved states stay in this browser and work without an account.</div>';
    return;
  }
  localStatesEl.innerHTML = localStates
    .map((state) =>
      stateItemHtml({
        id: state.id,
        kind: 'local',
        name: state.name,
        createdAt: state.createdAt,
        size: state.size,
        incompatible: !isCompatible(state.meta),
      }),
    )
    .join('');
}

async function refreshLocalStates(): Promise<void> {
  try {
    localStates = await getAllLocalStates();
  } catch (error) {
    console.warn('Local state read failed:', error);
    localStates = [];
  }
  renderLocalStates();
}

/* ----------------------------- Cloud save states ----------------------------- */

function renderCloudStates(): void {
  if (!user) {
    accountStatesBlock.hidden = true;
    return;
  }
  accountStatesBlock.hidden = false;
  const used = cloudStates.reduce((sum, row) => sum + Number(row.size_bytes), 0);
  accountUsageText.textContent = `${formatBytes(used)} of ${formatBytes(QUOTA_BYTES)} used`;
  accountUsageBar.style.width = `${Math.min(100, (used / QUOTA_BYTES) * 100)}%`;

  const usable = cloudStates.filter((row) => isCompatible(row.meta));
  const latest = usable.find((row) => row.is_latest) ?? usable[0];
  restoreLatestBtn.disabled = !latest || restoring;

  if (cloudLoading) {
    cloudStatesEl.innerHTML = '<div class="empty">Loading account save states...</div>';
    return;
  }
  if (cloudStates.length === 0) {
    cloudStatesEl.innerHTML = '<div class="empty">No account saves yet. Save a state and it will be available on any browser after you sign in.</div>';
    return;
  }
  cloudStatesEl.innerHTML = cloudStates
    .map((row) =>
      stateItemHtml({
        id: row.id,
        kind: 'cloud',
        name: row.name,
        createdAt: row.created_at,
        size: Number(row.size_bytes),
        latest: row.is_latest,
        incompatible: !isCompatible(row.meta),
      }),
    )
    .join('');
}

async function loadCloudStates(): Promise<void> {
  if (!user || !supabaseConfigured) {
    cloudStates = [];
    cloudLoading = false;
    renderCloudStates();
    return;
  }
  cloudLoading = true;
  renderCloudStates();
  try {
    cloudStates = await listCloudStates();
  } catch (error) {
    cloudStates = [];
    showToast(`Could not load account save states: ${errText(error)}`, 'error');
  } finally {
    cloudLoading = false;
    renderCloudStates();
    refreshSaveControls();
  }
}

/* ----------------------------- Save and restore ----------------------------- */

async function handleSave(): Promise<void> {
  if (!emuStarted || saving || restoring || installing) return;
  const name = (saveNameInput.value.trim() || defaultStateName()).slice(0, 80);
  saving = true;
  refreshSaveControls();
  saveBtn.textContent = 'Saving...';
  try {
    saveNote.textContent = 'Freezing CPU, memory and devices...';
    let raw: ArrayBuffer | null = await emulator.saveState();
    // Keep the state uncompressed. Compressing the whole ~600 MB buffer in one
    // browser stream ran out of memory; the raw blob is uploaded in 40 MiB parts.
    const snapshotBlob = new Blob([raw], { type: 'application/octet-stream' });
    raw = null;

    const id = crypto.randomUUID();
    const localState: LocalState = {
      id,
      name,
      createdAt: new Date().toISOString(),
      size: snapshotBlob.size,
      meta: { ...SNAPSHOT_META },
      blob: snapshotBlob,
    };
    saveNote.textContent = 'Storing a copy in this browser...';
    await putLocalState(localState);
    await refreshLocalStates();

    let uploaded = false;
    if (user && supabaseConfigured) {
      saveNote.textContent = 'Uploading to your account...';
      try {
        await uploadSnapshot(user.id, id, name, snapshotBlob, { ...SNAPSHOT_META }, (message) => {
          saveNote.textContent = message;
        });
        uploaded = true;
        await loadCloudStates();
      } catch (uploadError) {
        showToast(`Saved in this browser only. Account upload failed: ${errText(uploadError)}`, 'error');
      }
    }

    if (!user) {
      showToast(`Saved "${name}" in this browser. Sign in to store it in your account.`);
    } else if (uploaded) {
      showToast(`Saved "${name}" in this browser and your account.`);
    }
    saveNameInput.value = '';
  } catch (error) {
    showToast(`Save failed: ${errText(error)}`, 'error');
  } finally {
    saving = false;
    saveBtn.textContent = 'Save state';
    refreshSaveControls();
  }
}

saveBtn.addEventListener('click', () => void handleSave());
saveNameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void handleSave();
  }
});

interface ActiveRestore {
  id: string;
  kind: 'local' | 'cloud';
}

let activeRestore: ActiveRestore | null = null;

function renderBusyState(): void {
  renderLocalStates();
  renderCloudStates();
}

function setRestoreBusy(id: string | null, kind: 'local' | 'cloud' | null = null): void {
  activeRestore = id && kind ? { id, kind } : null;
  if (id) {
    if (kind === 'local') {
      localStatesEl.querySelectorAll<HTMLElement>('.state-item').forEach((el) => el.classList.add('is-busy'));
    }
    // Cloud list: rebuild with the active id marked busy.
    if (kind === 'cloud' && user) {
      cloudStatesEl.innerHTML = cloudStates
        .map((row) =>
          stateItemHtml({
            id: row.id,
            kind: 'cloud',
            name: row.name,
            createdAt: row.created_at,
            size: Number(row.size_bytes),
            latest: row.is_latest,
            incompatible: !isCompatible(row.meta),
            busyId: id,
          }),
        )
        .join('');
    }
  } else {
    renderBusyState();
  }
  refreshSaveControls();
}

async function restoreBlob(snapshotBlob: Blob, label: string): Promise<void> {
  showOverlay({
    kicker: 'RESTORING STATE',
    title: `Loading "${label}"`,
    text: 'Reading the snapshot in this browser...',
    busy: true,
  });
  let raw: ArrayBuffer | null = await snapshotBlob.arrayBuffer();

  if (!emuStarted) {
    showOverlay({
      kicker: 'RESTORING STATE',
      title: `Loading "${label}"`,
      text: 'Starting the emulator core...',
      busy: true,
    });
    await startEmulator(true);
    emuStarted = true;
    emulator.cancelBootMenuKeys();
  }

  showOverlay({
    kicker: 'RESTORING STATE',
    title: `Loading "${label}"`,
    text: 'Restoring CPU, memory and devices...',
    busy: true,
  });
  await emulator.restoreState(raw);
  raw = null;
  hideOverlay();
  setStatus('booting', `Restored "${label}". Use the screen below.`);
  showToast(`Restored "${label}".`);
}

async function tryRestore(load: () => Promise<void>): Promise<void> {
  if (restoring || installing) return;
  restoring = true;
  refreshSaveControls();
  try {
    await load();
  } catch (error) {
    hideOverlay();
    if (!emuStarted) {
      showOverlay({
        kicker: 'RESTORE FAILED',
        title: 'That state did not load',
        text: errText(error),
        buttonLabel: 'Start Android',
      });
      setStatus('idle', 'Not started');
    }
    showToast(`Restore failed: ${errText(error)}`, 'error');
  } finally {
    restoring = false;
    setRestoreBusy(null);
    refreshSaveControls();
  }
}

async function restoreLocal(state: LocalState): Promise<void> {
  if (!isCompatible(state.meta)) {
    showToast('This local state came from another emulator version.', 'error');
    return;
  }
  setRestoreBusy(state.id, 'local');
  await tryRestore(async () => {
    await restoreBlob(state.blob, state.name);
  });
}

async function restoreCloud(row: SnapshotRow): Promise<void> {
  if (!isCompatible(row.meta)) {
    showToast('This state was made with a different emulator or Android image version.', 'error');
    return;
  }
  setRestoreBusy(row.id, 'cloud');
  await tryRestore(async () => {
    showOverlay({
      kicker: 'RESTORING STATE',
      title: `Loading "${row.name}"`,
      text: 'Downloading from your account...',
      busy: true,
    });
    const snapshotBlob = await downloadSnapshotBlob(row, (message) => updateOverlayText(message));
    await restoreBlob(snapshotBlob, row.name);
  });
}

localStatesEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!button) return;
  const id = button.dataset.id;
  const action = button.dataset.action;
  const state = localStates.find((item) => item.id === id);
  if (!state) return;

  if (action === 'restore') {
    void restoreLocal(state);
  } else if (action === 'delete') {
    if (!window.confirm(`Delete the browser copy "${state.name}"?`)) return;
    void deleteLocalState(state.id)
      .then(async () => {
        await refreshLocalStates();
        showToast(`Deleted the browser copy "${state.name}".`);
      })
      .catch((error) => showToast(`Delete failed: ${errText(error)}`, 'error'));
  }
});

cloudStatesEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!button) return;
  const id = button.dataset.id;
  const action = button.dataset.action;
  const row = cloudStates.find((item) => item.id === id);
  if (!row) return;

  if (action === 'restore') {
    void restoreCloud(row);
  } else if (action === 'delete') {
    if (!window.confirm(`Delete "${row.name}" from your account?`)) return;
    void deleteCloudState(row)
      .then(async () => {
        await loadCloudStates();
        showToast(`Deleted "${row.name}" from your account.`);
      })
      .catch((error) => showToast(`Delete failed: ${errText(error)}`, 'error'));
  }
});

restoreLatestBtn.addEventListener('click', () => {
  const usable = cloudStates.filter((row) => isCompatible(row.meta));
  const latest = usable.find((row) => row.is_latest) ?? usable[0];
  if (latest) void restoreCloud(latest);
});

/* ----------------------------- Account UI ----------------------------- */

function friendlyAuthError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) return 'That email and password do not match an account.';
  if (lower.includes('email not confirmed')) return 'Confirm your email with the code first.';
  if (lower.includes('already registered')) return 'An account with this email already exists. Sign in instead.';
  if (lower.includes('rate limit') || lower.includes('too many') || lower.includes('security purposes')) {
    return 'Too many attempts for now. Wait a minute and try again.';
  }
  if (lower.includes('password should be')) return 'Use a password with at least 8 characters.';
  if (lower.includes('unable to validate email') || lower.includes('invalid email')) return 'Enter a valid email address.';
  return message;
}

function setFormMessage(elementId: string, text: string, kind: 'error' | 'ok' | 'info' = 'info'): void {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = text;
  el.dataset.kind = kind;
}

function clearResendTicker(): void {
  if (resendTicker !== null) {
    window.clearInterval(resendTicker);
    resendTicker = null;
  }
}

function renderAccount(): void {
  clearResendTicker();
  if (!supabaseConfigured) {
    accountBody.innerHTML =
      '<div class="notice">Accounts are not configured. Add <b>VITE_SUPABASE_URL</b> and <b>VITE_SUPABASE_ANON_KEY</b> to the build environment, then rebuild.</div>';
    return;
  }
  if (user) {
    const email = user.email ?? 'Signed in';
    const initial = email.slice(0, 1).toUpperCase();
    accountBody.innerHTML = `<div class="user-card">
      <div class="avatar" aria-hidden="true">${esc(initial)}</div>
      <div class="user-meta">
        <span class="user-mail" title="${esc(email)}">${esc(email)}</span>
        <span class="user-sub"><i></i> Signed in · account sync on</span>
      </div>
      <button id="signout-btn" class="btn ghost small" type="button">Sign out</button>
    </div>`;
    byId<HTMLButtonElement>('signout-btn').addEventListener('click', () => {
      void supabase.auth.signOut().then(() => showToast('Signed out. Browser save states stay on this computer.'));
    });
    return;
  }
  if (pendingEmail) {
    renderCodeEntry();
    return;
  }

  const isSignup = authMode === 'signup';
  accountBody.innerHTML = `
    <div class="auth-tabs" role="tablist" aria-label="Account action">
      <button type="button" class="auth-tab${!isSignup ? ' is-active' : ''}" data-mode="signin" role="tab" aria-selected="${!isSignup}">Sign in</button>
      <button type="button" class="auth-tab${isSignup ? ' is-active' : ''}" data-mode="signup" role="tab" aria-selected="${isSignup}">Create account</button>
    </div>
    <form id="auth-form" class="auth-form" novalidate>
      <label>Email
        <input id="auth-email" type="email" autocomplete="email" placeholder="you@example.com" required />
      </label>
      <label>Password
        <input id="auth-password" type="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" placeholder="At least 8 characters" minlength="8" required />
      </label>
      <button id="auth-submit" class="btn primary wide" type="submit">${isSignup ? 'Create account' : 'Sign in'}</button>
    </form>
    <p class="form-note">${isSignup
      ? 'Supabase emails an 8-digit verification code. The account becomes active after you enter it.'
      : 'Sign in to save states to your account and restore them on another browser.'}</p>
    <p id="auth-msg" class="form-msg" role="alert"></p>`;

  accountBody.querySelectorAll<HTMLButtonElement>('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      authMode = tab.dataset.mode === 'signup' ? 'signup' : 'signin';
      renderAccount();
    });
  });

  const form = byId<HTMLFormElement>('auth-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleAuthSubmit();
  });
}

async function handleAuthSubmit(): Promise<void> {
  const emailInput = document.getElementById('auth-email') as HTMLInputElement | null;
  const passwordInput = document.getElementById('auth-password') as HTMLInputElement | null;
  const submit = document.getElementById('auth-submit') as HTMLButtonElement | null;
  if (!emailInput || !passwordInput || !submit) return;

  const email = emailInput.value.trim().toLowerCase();
  const password = passwordInput.value;
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    setFormMessage('auth-msg', 'Enter a valid email address.', 'error');
    return;
  }
  if (password.length < 8) {
    setFormMessage('auth-msg', 'Use at least 8 characters for the password.', 'error');
    return;
  }

  submit.disabled = true;
  submit.textContent = authMode === 'signup' ? 'Creating account...' : 'Signing in...';
  setFormMessage('auth-msg', 'Contacting Supabase...', 'info');

  try {
    if (authMode === 'signup') {
      const { data, error } = await supabase.auth.signUp({ email, password });
      if (error) throw error;
      if (data.session) {
        user = data.session.user;
        pendingEmail = null;
        renderAccount();
        await loadCloudStates();
        showToast('Account created and signed in.');
      } else {
        pendingEmail = email;
        resendUntil = Date.now() + 60_000;
        codeNotice = 'If this email is new, a verification code is on its way. Check spam too. If you already have an account, use Sign in instead.';
        renderCodeEntry();
      }
    } else {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      user = data.user;
      pendingEmail = null;
      renderAccount();
      await loadCloudStates();
      showToast('Signed in. Account save states are ready.');
    }
  } catch (error) {
    if (submit.isConnected) {
      submit.disabled = false;
      submit.textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
    }
    setFormMessage('auth-msg', friendlyAuthError(errText(error)), 'error');
  }
}

function updateResendButton(): void {
  const button = document.getElementById('resend-btn') as HTMLButtonElement | null;
  if (!button) {
    clearResendTicker();
    return;
  }
  const seconds = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
  if (seconds > 0) {
    button.disabled = true;
    button.textContent = `Resend in ${seconds}s`;
  } else {
    button.disabled = false;
    button.textContent = 'Resend code';
    clearResendTicker();
  }
}

function renderCodeEntry(): void {
  if (!pendingEmail) return;
  clearResendTicker();
  const email = pendingEmail;
  accountBody.innerHTML = `
    <div class="code-head">
      <p class="eyebrow">VERIFY YOUR EMAIL</p>
      <h3>Check your inbox</h3>
      <p>Enter the verification code sent to <b>${esc(email)}</b>.</p>
    </div>
    <form id="code-form" class="auth-form" novalidate>
      <label>Verification code
        <input id="code-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="8-digit code" aria-label="Verification code" required />
      </label>
      <button id="code-submit" class="btn primary wide" type="submit">Verify and sign in</button>
    </form>
    <div class="code-actions">
      <button id="resend-btn" class="btn ghost small" type="button">Resend code</button>
      <button id="change-email-btn" class="link-btn" type="button">Use another email</button>
    </div>
    <p id="code-msg" class="form-msg">${esc(codeNotice)}</p>`;

  const form = byId<HTMLFormElement>('code-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleVerifyCode();
  });
  byId<HTMLButtonElement>('resend-btn').addEventListener('click', () => void handleResend());
  byId<HTMLButtonElement>('change-email-btn').addEventListener('click', () => {
    pendingEmail = null;
    codeNotice = '';
    renderAccount();
  });
  const codeInput = byId<HTMLInputElement>('code-input');
  codeInput.focus();
  updateResendButton();
  if (resendUntil > Date.now()) {
    resendTicker = window.setInterval(updateResendButton, 1000);
  }
}

async function handleVerifyCode(): Promise<void> {
  const input = document.getElementById('code-input') as HTMLInputElement | null;
  const submit = document.getElementById('code-submit') as HTMLButtonElement | null;
  if (!input || !submit || !pendingEmail) return;
  const token = input.value.replace(/\s+/g, '');
  if (!/^\d{6,10}$/.test(token)) {
    setFormMessage('code-msg', 'Enter the numeric code from the email.', 'error');
    return;
  }
  submit.disabled = true;
  submit.textContent = 'Verifying...';
  setFormMessage('code-msg', 'Checking the code with Supabase...', 'info');
  try {
    const { data, error } = await supabase.auth.verifyOtp({
      email: pendingEmail,
      token,
      type: 'signup',
    });
    if (error) throw error;
    if (!data.session || !data.user) throw new Error('The code was accepted, but no session was returned. Try signing in.');
    user = data.user;
    pendingEmail = null;
    codeNotice = '';
    renderAccount();
    await loadCloudStates();
    showToast('Email verified. You are signed in.');
  } catch (error) {
    if (submit.isConnected) {
      submit.disabled = false;
      submit.textContent = 'Verify and sign in';
    }
    setFormMessage('code-msg', friendlyAuthError(errText(error)), 'error');
  }
}

async function handleResend(): Promise<void> {
  if (!pendingEmail) return;
  const button = document.getElementById('resend-btn') as HTMLButtonElement | null;
  if (button) button.disabled = true;
  try {
    const { error } = await supabase.auth.resend({ type: 'signup', email: pendingEmail });
    if (error) throw error;
    resendUntil = Date.now() + 60_000;
    codeNotice = 'A new code was sent. It can take a minute to arrive.';
    setFormMessage('code-msg', codeNotice, 'ok');
    updateResendButton();
    if (resendTicker === null) resendTicker = window.setInterval(updateResendButton, 1000);
  } catch (error) {
    setFormMessage('code-msg', friendlyAuthError(errText(error)), 'error');
    updateResendButton();
  }
}

/* ----------------------------- Boot ----------------------------- */

async function init(): Promise<void> {
  showOverlay(IDLE_OVERLAY);
  setStatus('idle', 'Not started');
  await refreshLocalStates();

  if (!supabaseConfigured) {
    renderAccount();
    renderCloudStates();
    return;
  }

  supabase.auth.onAuthStateChange((_event, session) => {
    const nextUser = session?.user ?? null;
    const changed = nextUser?.id !== user?.id;
    user = nextUser;
    if (user) pendingEmail = null;
    if (changed) {
      window.setTimeout(() => {
        renderAccount();
        void loadCloudStates();
        refreshSaveControls();
      }, 0);
    }
  });

  try {
    const { data } = await supabase.auth.getSession();
    user = data.session?.user ?? null;
  } catch (error) {
    console.warn('Session restore failed:', error);
    user = null;
  }
  renderAccount();
  await loadCloudStates();
  refreshSaveControls();
}

void init();
