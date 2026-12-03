/**
 * The paths the SDK may `POST` to on the configured endpoint.
 */
export const ALLOWED_REQUEST_PATHS = [
  '/api/v3/data/',
  '/api/v3/banners/sync',
] as const;

/**
 * How long to wait for the SDK to report a flush before committing anyway.
 * Requests that are still running are aborted when the handler returns.
 */
export const FLUSH_TIMEOUT_MS = 25_000;

/**
 * How long `getBanner` waits for `/api/v3/banners/sync` before aborting and
 * falling back to cached banners.
 */
export const BANNERS_REFRESH_TIMEOUT_MS = 5_000;

/**
 * Custom event names logged alongside banner interactions, matching Mobile.
 */
export const BANNER_CUSTOM_EVENTS = {
  impression: 'Banner Display',
  click: 'Banner Select',
  dismiss: 'Banner Dismissed',
} as const;

/**
 * Timeout applied to individual SDK requests.
 */
export const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Braze session inactivity timeout in seconds.
 */
export const SESSION_TIMEOUT_SECONDS = 1_800;

/**
 * The key under which the SDK storage is persisted in snap state.
 */
export const STORAGE_STATE_KEY = 'braze';

/**
 * Only keys with this prefix are persisted. Others, such as the `ab.test`
 * probe the SDK writes when it starts, only live in memory.
 */
export const PERSISTED_KEY_PREFIX = 'ab.storage.';

/**
 * The SDK stores in-app message triggers under this prefix. MetaMask does not
 * show in-app messages, so they only live in memory and never use the
 * persisted storage budget.
 */
export const IN_MEMORY_KEY_PREFIX = 'ab.storage.triggers';
