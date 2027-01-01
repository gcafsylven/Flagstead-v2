// Single version & cache-bust source of truth for Flagstead 3D (v2).
// Run `npm run bump` before deploying so browsers detect new builds and never stay stuck on cached files.
export const APP_VERSION = '2.8.15';
export const ASSET_VERSION = '40';
export const ASSET_QUERY = `v=${ASSET_VERSION}`;

const STORAGE_VERSION_KEY = 'flagstead_v2_version';
const SESSION_RELOAD_KEY = 'flagstead_v2_reloaded';
const CHECK_THROTTLE_MS = 60_000;

let checkInFlight = false;
let lastCheckAt = 0;

function stripReloadQueryParam() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_v')) {
      url.searchParams.delete('_v');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  } catch { /* ignore */ }
}

async function revalidateAndReload(targetVersion, modules = []) {
  try {
    sessionStorage.setItem(SESSION_RELOAD_KEY, targetVersion);
    localStorage.setItem(STORAGE_VERSION_KEY, targetVersion);
  } catch { /* ignore */ }

  const refreshUrls = new Set(['./index.html', ...modules]);
  const refreshPromise = Promise.allSettled(
    [...refreshUrls].map((u) => fetch(u, { cache: 'reload' }))
  );
  const timeoutPromise = new Promise((resolve) => setTimeout(resolve, 4000));
  await Promise.race([refreshPromise, timeoutPromise]);

  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.allSettled(keys.map((k) => window.caches.delete(k)));
    }
  } catch { /* ignore */ }

  try {
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('_v', targetVersion);
    window.location.replace(nextUrl.toString());
  } catch {
    window.location.reload();
  }
}

export async function checkForNewVersion({ force = false } = {}) {
  if (typeof window === 'undefined' || checkInFlight) return;
  const now = Date.now();
  if (!force && now - lastCheckAt < CHECK_THROTTLE_MS) return;
  checkInFlight = true;
  lastCheckAt = now;

  try {
    const res = await fetch(`./version.json?_=${now}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const remoteVer = typeof data?.version === 'string' ? data.version.trim() : '';
    if (!remoteVer) return;

    let storedVer = null;
    let reloadedVer = null;
    try {
      storedVer = localStorage.getItem(STORAGE_VERSION_KEY);
      reloadedVer = sessionStorage.getItem(SESSION_RELOAD_KEY);
    } catch { /* ignore */ }

    const needsRemoteUpdate = remoteVer !== APP_VERSION;
    const needsStoredRefresh = storedVer !== null && storedVer !== APP_VERSION;
    const targetVer = needsRemoteUpdate ? remoteVer : APP_VERSION;

    if ((needsRemoteUpdate || needsStoredRefresh) && reloadedVer !== targetVer) {
      await revalidateAndReload(targetVer, Array.isArray(data?.modules) ? data.modules : []);
      return;
    }

    try {
      localStorage.setItem(STORAGE_VERSION_KEY, APP_VERSION);
    } catch { /* ignore */ }
  } catch {
    // Offline or sandboxed environment — silently ignore
  } finally {
    checkInFlight = false;
  }
}

export function initVersionCheck() {
  if (typeof window === 'undefined') return;
  stripReloadQueryParam();
  window.__FLAGSTEAD_VERSION__ = { app: APP_VERSION, asset: ASSET_VERSION };

  const lbl = document.getElementById('v2-version-label');
  if (lbl) lbl.textContent = `Flagstead 3D · v${APP_VERSION}`;

  checkForNewVersion({ force: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForNewVersion();
    }
  });
}
