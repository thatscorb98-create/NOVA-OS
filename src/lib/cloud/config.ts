import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Public Supabase connection.
 *
 * A build can ship defaults from EXPO_PUBLIC_SUPABASE_URL and
 * EXPO_PUBLIC_SUPABASE_ANON_KEY, and the owner can connect a project from the
 * setup screen without rebuilding. Both values are public by design: row level
 * security decides what the signed-in owner can read or write. A service-role
 * key, Stripe secret or model key must never be stored here.
 */

export interface CloudConnection {
  url: string;
  key: string;
}

const STORAGE_KEY = 'nova.cloud.connection.v1';

const buildTime: CloudConnection = {
  url: (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, ''),
  key: (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '').trim(),
};

let active: CloudConnection = { ...buildTime };
let loaded = false;

function clean(url: string, key: string): CloudConnection {
  return { url: url.trim().replace(/\/+$/, ''), key: key.trim() };
}

/** Reads the role claim from a legacy Supabase JWT without a dependency. */
function jwtRole(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  let bits = 0;
  let value = 0;
  let json = '';

  for (const char of normalized) {
    const index = alphabet.indexOf(char);
    if (index === -1) continue;
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      json += String.fromCharCode((value >> bits) & 0xff);
    }
  }

  try {
    const parsed = JSON.parse(json) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

export function getCloudConfig(): CloudConnection {
  return { ...active };
}

/** True only when both values look usable. No network call is made here. */
export function hasCloudConfig(): boolean {
  return validateCloudConnection(active.url, active.key) === null;
}

/** The reason the values cannot be used, or null when they can. */
export function validateCloudConnection(url: string, key: string): string | null {
  const value = clean(url, key);

  if (!/^https:\/\/[^\s/]+$/i.test(value.url)) {
    return 'The Project URL should look like https://your-project-ref.supabase.co';
  }
  if (value.key.length < 20) {
    return 'That key looks too short. Copy the whole Publishable key.';
  }
  if (/^sb_secret_/i.test(value.key)) {
    return 'That is a secret key. Use the Publishable key (sb_publishable_…): a secret key must never be on the phone.';
  }
  if (/^eyJ/.test(value.key) && jwtRole(value.key) === 'service_role') {
    return 'That is the service-role key. Use the Publishable key instead: the service-role key bypasses row security and must never be in the app.';
  }
  if (!/^sb_publishable_/i.test(value.key) && !/^eyJ/.test(value.key)) {
    return 'Paste the Publishable key from Supabase. It starts with sb_publishable_.';
  }

  return null;
}

/**
 * Loads the values saved by the setup screen once. Build-time values are the
 * fallback, so an APK built with repository variables still works untouched.
 */
export async function loadStoredCloudConnection(): Promise<void> {
  if (loaded) return;
  loaded = true;

  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;

    const parsed = JSON.parse(raw) as { url?: unknown; key?: unknown };
    if (typeof parsed.url !== 'string' || typeof parsed.key !== 'string') return;
    if (validateCloudConnection(parsed.url, parsed.key) !== null) return;

    active = clean(parsed.url, parsed.key);
  } catch {
    // A malformed entry falls back to the build-time values.
  }
}

export async function saveCloudConnection(url: string, key: string): Promise<void> {
  const error = validateCloudConnection(url, key);
  if (error) throw new Error(error);

  active = clean(url, key);
  loaded = true;
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(active));
}

export async function clearCloudConnection(): Promise<void> {
  active = { ...buildTime };
  loaded = true;
  await AsyncStorage.removeItem(STORAGE_KEY);
}

/**
 * Proves the URL and the key with a real request before they are saved.
 *
 * `/auth/v1/health` is used on purpose, never `GET /rest/v1/`: the latter is the
 * Data API's OpenAPI root and Supabase accepts only secret keys there, so a
 * correct publishable key gets a 401 from it (API keys → known limitations).
 * The auth health route accepts publishable and legacy anon keys alike and
 * touches no table, so a failure here really is a wrong key or a wrong host.
 */
export async function testCloudConnection(url: string, key: string): Promise<string | null> {
  const error = validateCloudConnection(url, key);
  if (error) return error;

  const value = clean(url, key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(`${value.url}/auth/v1/health`, {
      method: 'GET',
      headers: { apikey: value.key, accept: 'application/json' },
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403) {
      const detail = await rejectionDetail(response);
      return detail
        ? `Supabase rejected the key: ${detail}`
        : 'Supabase rejected that key. Copy the Publishable key again and retry.';
    }
    if (!response.ok) {
      return `The project answered HTTP ${response.status}. Check the Project URL.`;
    }

    return null;
  } catch {
    return 'Could not reach that project. Check the URL and your connection, then retry.';
  } finally {
    clearTimeout(timer);
  }
}

/** The gateway's own message when it sends one, so the error is actionable. */
async function rejectionDetail(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    const message = typeof body.message === 'string' ? body.message : body.error;
    if (typeof message !== 'string' || message.length === 0 || message.length > 120) return null;
    return message;
  } catch {
    return null;
  }
}
