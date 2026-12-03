import nock from 'nock';

import { stubSnap } from '../tests/snap';
import { brazeSdkLoader } from './braze-sdk';
import { SESSION_TIMEOUT_SECONDS, STORAGE_STATE_KEY } from './constants';
import { abortRequests, drainRequests } from './network';
import { BrazeMethod, onClientRequest } from './rpc';
import { resetRuntime } from './runtime';
import * as globals from './shims/globals';
import type { ProvidedGlobal } from './shims/provided-globals';
import { PROVIDED_GLOBALS } from './shims/provided-globals';
import { resetStorage } from './storage';

const shims: Record<ProvidedGlobal, unknown> = globals;

const API_KEY = '00000000-0000-0000-0000-000000000000';
const ENDPOINT = 'sdk.iad-01.braze.com';

type DataRequest = {
  attributes?: { user_id?: string; language?: string }[];
  device_id?: string;
  device?: Record<string, string>;
  events?: { name: string; user_id?: string }[];
};

/**
 * Identify the device as a user through the client request handler.
 *
 * @param profileId - The profile ID.
 * @param language - The language, if any.
 * @returns The handler result.
 */
async function syncUser(
  profileId: string,
  language?: string,
): Promise<{ flushed: boolean }> {
  return (await onClientRequest({
    request: {
      jsonrpc: '2.0',
      id: 1,
      method: BrazeMethod.SyncUser,
      params: {
        profileId,
        ...(language === undefined ? {} : { language }),
        config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
      },
    },
  })) as { flushed: boolean };
}

/**
 * Stop the snap the way the client does when it idles: the SDK and the
 * in-memory storage are gone, only snap state remains.
 */
async function restartSnap(): Promise<void> {
  (await brazeSdkLoader.load()).destroy();
  abortRequests();
  await drainRequests();
  resetStorage();
  resetRuntime();
}

/**
 * Get the user IDs of the events in a list of requests.
 *
 * @param requests - The requests.
 * @returns The user IDs.
 */
function getEventUserIds(requests: DataRequest[]): (string | undefined)[] {
  return requests.flatMap(({ events = [] }) =>
    events.map(({ user_id: userId }) => userId),
  );
}

/**
 * Get the names of the events in a list of requests.
 *
 * @param requests - The requests.
 * @returns The event names.
 */
function getEventNames(requests: DataRequest[]): string[] {
  return requests.flatMap(({ events = [] }) => events.map(({ name }) => name));
}

describe('Braze Web SDK in the snap globals', () => {
  let requests: DataRequest[];

  beforeEach(() => {
    resetRuntime();
    resetStorage();
    for (const name of PROVIDED_GLOBALS) {
      if (name !== 'fetch') {
        vi.stubGlobal(name, shims[name]);
      }
    }

    requests = [];
    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, (_uri, body) => {
        requests.push(body as DataRequest);
        return {};
      });
  });

  afterEach(async () => {
    await restartSnap();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('identifies the user and keeps the device and session across restarts', async () => {
    const { state, request } = stubSnap();

    await syncUser('profile-a');

    expect(getEventNames(requests)).toContain('ss');
    const deviceId = requests[0]?.device_id;
    expect(deviceId).toStrictEqual(expect.any(String));
    expect(getEventUserIds(requests)).toContain('profile-a');
    expect(requests[0]?.device).toStrictEqual({
      time_zone: expect.any(String),
    });

    const persisted = state.get(STORAGE_STATE_KEY) as {
      items: Record<string, string>;
    };
    expect(Object.keys(persisted.items)).toStrictEqual(
      expect.arrayContaining([
        `ab.storage.deviceId.${API_KEY}`,
        `ab.storage.userId.${API_KEY}`,
        `ab.storage.sessionId.${API_KEY}`,
      ]),
    );
    expect(
      request.mock.calls.filter(([{ method }]) => method === 'snap_setState'),
    ).toHaveLength(1);

    await restartSnap();
    requests = [];

    await syncUser('profile-a');

    expect(getEventNames(requests)).not.toContain('ss');
    for (const { device_id: requestDeviceId } of requests) {
      expect(requestDeviceId).toBe(deviceId);
    }
    const persistedAfterRestart = state.get(STORAGE_STATE_KEY) as {
      items: Record<string, string>;
    };
    expect(
      persistedAfterRestart.items[`ab.storage.userId.${API_KEY}`],
    ).toContain('g:profile-a|');
  });

  it('switches to another user', async () => {
    const { state } = stubSnap();
    await syncUser('profile-a');
    requests = [];

    await syncUser('profile-b');

    expect(getEventUserIds(requests)).toContain('profile-b');
    const persisted = state.get(STORAGE_STATE_KEY) as {
      items: Record<string, string>;
    };
    expect(persisted.items[`ab.storage.userId.${API_KEY}`]).toContain(
      'g:profile-b|',
    );
  });

  it('sends the language with session start in one request and only once per user', async () => {
    stubSnap();

    await syncUser('profile-a', 'fr');

    expect(requests).toHaveLength(1);
    expect(getEventNames(requests)).toContain('ss');
    expect(requests.flatMap(({ attributes = [] }) => attributes)).toStrictEqual(
      [{ user_id: 'profile-a', language: 'fr' }],
    );

    await restartSnap();
    requests = [];
    await syncUser('profile-a', 'fr');

    expect(requests.flatMap(({ attributes = [] }) => attributes)).toStrictEqual(
      [],
    );
  });

  it('re-sends the language with the new session after the session timeout expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    stubSnap();

    await syncUser('profile-a', 'fr');
    expect(requests).toHaveLength(1);

    await restartSnap();
    requests = [];
    await vi.advanceTimersByTimeAsync((SESSION_TIMEOUT_SECONDS - 60) * 1000);
    await syncUser('profile-a', 'fr');
    expect(requests).toStrictEqual([]);

    await restartSnap();
    requests = [];
    await vi.advanceTimersByTimeAsync(SESSION_TIMEOUT_SECONDS * 1000 + 1);
    await syncUser('profile-a', 'fr');

    expect(requests).toHaveLength(1);
    expect(getEventNames(requests)).toStrictEqual(
      expect.arrayContaining(['se', 'ss']),
    );
    expect(requests.flatMap(({ attributes = [] }) => attributes)).toStrictEqual(
      [{ user_id: 'profile-a', language: 'fr' }],
    );
  });

  it('sends nothing and writes state at most once when the user is unchanged', async () => {
    const { request } = stubSnap();
    await syncUser('profile-a');
    request.mockClear();
    requests = [];

    expect(await syncUser('profile-a')).toStrictEqual({ flushed: true });

    expect(requests).toStrictEqual([]);
    expect(
      request.mock.calls.filter(([{ method }]) => method === 'snap_setState')
        .length,
    ).toBeLessThanOrEqual(1);
  });

  it('preserves queued session and language across 500 errors and flushes on retry', async () => {
    nock.cleanAll();
    nock(`https://${ENDPOINT}`).post('/api/v3/data/').reply(500, {});
    stubSnap();

    expect(await syncUser('profile-a', 'fr')).toStrictEqual({ flushed: false });
    expect(requests).toStrictEqual([]);

    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, (_uri, body) => {
        requests.push(body as DataRequest);
        return {};
      });
    expect(await syncUser('profile-a', 'fr')).toStrictEqual({ flushed: true });
    expect(getEventNames(requests)).toContain('ss');
    expect(requests.flatMap(({ attributes = [] }) => attributes)).toStrictEqual(
      [{ user_id: 'profile-a', language: 'fr' }],
    );
  });

  it('does not wedge rate-limit timers across RPCs after idle teardown', async () => {
    vi.useFakeTimers();
    nock.cleanAll();
    const serverTime = Date.now();
    nock(`https://${ENDPOINT}`)
      .post('/api/v3/data/')
      .reply(200, (_uri, body) => {
        requests.push(body as DataRequest);
        return {
          config: {
            time: serverTime,
            global_request_rate_limit: {
              enabled: true,
              capacity: 10,
              refill_rate: 10,
              endpoint_overrides: {
                data: { capacity: 10, refill_rate: 10 },
              },
            },
          },
        };
      });
    const { state } = stubSnap();

    expect(await syncUser('profile-a')).toStrictEqual({ flushed: true });

    // Exhaust the persisted token bucket so the SDK schedules NetworkManager's
    // rate-limit retry timer (`NetworkManager.hd`), then time out flush so the
    // RPC exits without that timer firing.
    const persisted = state.get(STORAGE_STATE_KEY) as {
      version: 1;
      items: Record<string, string>;
    };
    persisted.items[`ab.storage.globalRateLimitCurrentTokenCount.${API_KEY}`] =
      JSON.stringify({ v: 0 });
    persisted.items[`ab.storage.lastSdkReq.${API_KEY}`] = JSON.stringify({
      v: Date.now(),
    });

    const rateLimitedSync = syncUser('profile-b');
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await rateLimitedSync).toStrictEqual({ flushed: false });

    // Advance time enough for tokens to refill, and ensure the next RPC sends
    // cleanly rather than getting stuck on stale `NetworkManager.hd` timers.
    await vi.advanceTimersByTimeAsync(20_000);
    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, (_uri, body) => {
        requests.push(body as DataRequest);
        return {};
      });
    expect(await syncUser('profile-c')).toStrictEqual({ flushed: true });
    expect(getEventUserIds(requests)).toContain('profile-c');
    vi.useRealTimers();
  });

  it('syncs banners, deduplicates impressions, and logs click/dismiss with real @braze/web-sdk', async () => {
    nock.cleanAll();
    const serverTime = Math.floor(Date.now() / 1000);
    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, (_uri, body) => {
        requests.push(body as DataRequest);
        return {
          config: {
            time: serverTime,
            banners: {
              enabled: true,
              max_placements: 5,
            },
            global_request_rate_limit: {
              enabled: true,
              capacity: 30,
              refill_rate: 30,
              endpoint_overrides: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'banners/sync': { capacity: 5, refill_rate: 180 },
              },
            },
          },
        };
      });
    nock(`https://${ENDPOINT}`)
      .post('/api/v3/banners/sync')
      .reply(200, (_uri, body) => ({
        request_time: (body as { time_ms: number }).time_ms,
        banners: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'extension-wallet-home': {
            banner: {
              id: 'banner-real',
              placement_id: 'extension-wallet-home',
              html: '<script>evil()</script>',
              is_test_send: false,
              is_control: false,
              expires_at: -1,
              stable_key: 'stable-real',
              properties: {
                title: { type: 'string', value: 'Swap promo' },
                body: { type: 'string', value: 'Try MetaMask Swaps' },
                // eslint-disable-next-line @typescript-eslint/naming-convention
                image_url: {
                  type: 'image',
                  value: 'https://cdn.example/swap.png',
                },
                deeplink: {
                  type: 'string',
                  value: 'https://link.metamask.io/swap',
                },
                // eslint-disable-next-line @typescript-eslint/naming-convention
                campaign_name: { type: 'string', value: 'Swaps' },
                // eslint-disable-next-line @typescript-eslint/naming-convention
                variant_name: { type: 'string', value: 'V1' },
              },
            },
          },
        },
      }));

    stubSnap();
    await syncUser('profile-a');
    requests = [];

    const banner = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 2,
        method: BrazeMethod.GetBanner,
        params: {
          placementId: 'extension-wallet-home',
          profileId: 'profile-a',
          config: {
            apiKey: API_KEY,
            endpoint: ENDPOINT,
            appVersion: '13.0.0',
          },
        },
      },
    });

    expect(banner).toStrictEqual({
      id: 'banner-real',
      placementId: 'extension-wallet-home',
      isControl: false,
      title: 'Swap promo',
      body: 'Try MetaMask Swaps',
      imageUrl: 'https://cdn.example/swap.png',
      ctaLabel: null,
      deeplink: 'https://link.metamask.io/swap',
    });

    await restartSnap();

    const firstImpression = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 3,
        method: BrazeMethod.LogBannerInteraction,
        params: {
          placementId: 'extension-wallet-home',
          bannerId: 'banner-real',
          profileId: 'profile-a',
          interaction: 'impression',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });
    expect(firstImpression).toStrictEqual({ logged: true, flushed: true });
    expect(getEventNames(requests)).toContain('ce');

    requests = [];
    await restartSnap();

    const duplicateImpression = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 4,
        method: BrazeMethod.LogBannerInteraction,
        params: {
          placementId: 'extension-wallet-home',
          bannerId: 'banner-real',
          profileId: 'profile-a',
          interaction: 'impression',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });
    expect(duplicateImpression).toStrictEqual({
      logged: false,
      flushed: false,
    });
    expect(requests).toStrictEqual([]);

    const click = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 5,
        method: BrazeMethod.LogBannerInteraction,
        params: {
          placementId: 'extension-wallet-home',
          bannerId: 'banner-real',
          profileId: 'profile-a',
          interaction: 'click',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });
    expect(click).toStrictEqual({ logged: true, flushed: true });
    expect(getEventNames(requests)).toContain('ce');

    requests = [];
    const dismissal = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 6,
        method: BrazeMethod.LogBannerInteraction,
        params: {
          placementId: 'extension-wallet-home',
          bannerId: 'banner-real',
          profileId: 'profile-a',
          interaction: 'dismiss',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });
    expect(dismissal).toStrictEqual({ logged: true, flushed: true });
    expect(getEventNames(requests)).toContain('ce');
  });

  it('returns cached banner immediately when the banners/sync bucket is exhausted', async () => {
    nock.cleanAll();
    const serverTime = Math.floor(Date.now() / 1000);
    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, () => ({
        config: {
          time: serverTime,
          banners: { enabled: true, max_placements: 5 },
          global_request_rate_limit: {
            enabled: true,
            capacity: 30,
            refill_rate: 30,
            endpoint_overrides: {
              // eslint-disable-next-line @typescript-eslint/naming-convention
              'banners/sync': { capacity: 5, refill_rate: 180 },
            },
          },
        },
      }));
    nock(`https://${ENDPOINT}`)
      .post('/api/v3/banners/sync')
      .reply(200, (_uri, body) => ({
        request_time: (body as { time_ms: number }).time_ms,
        banners: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'extension-wallet-home': {
            banner: {
              id: 'banner-cached',
              placement_id: 'extension-wallet-home',
              html: '',
              is_test_send: false,
              is_control: false,
              expires_at: -1,
              stable_key: 'stable-cached',
              properties: {
                body: { type: 'string', value: 'Cached banner' },
              },
            },
          },
        },
      }));

    const { state } = stubSnap();
    await syncUser('profile-a');
    await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 10,
        method: BrazeMethod.GetBanner,
        params: {
          placementId: 'extension-wallet-home',
          profileId: 'profile-a',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });

    // Exhaust the persisted `banners/sync` bucket and remove the HTTP mock so any
    // outbound `/banners/sync` request would fail the test.
    await restartSnap();
    const persisted = state.get(STORAGE_STATE_KEY) as {
      items: Record<string, string>;
    };
    persisted.items[`ab.storage.dynamicRateLimitCurrentTokenCount.${API_KEY}`] =
      JSON.stringify({ v: { 'banners/sync': 0 } });
    persisted.items[`ab.storage.lastReqToEndpoint.${API_KEY}`] = JSON.stringify(
      { v: { 'banners/sync': Date.now() } },
    );

    const cachedBanner = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 11,
        method: BrazeMethod.GetBanner,
        params: {
          placementId: 'extension-wallet-home',
          profileId: 'profile-a',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });
    expect(cachedBanner).toMatchObject({
      id: 'banner-cached',
      body: 'Cached banner',
    });
  });

  it('returns null immediately when banners are disabled in serverConfig', async () => {
    nock.cleanAll();
    nock(`https://${ENDPOINT}`)
      .persist()
      .post('/api/v3/data/')
      .reply(200, { config: { time: Math.floor(Date.now() / 1000) } });
    stubSnap();
    await syncUser('profile-a');

    const start = Date.now();
    const banner = await onClientRequest({
      request: {
        jsonrpc: '2.0',
        id: 12,
        method: BrazeMethod.GetBanner,
        params: {
          placementId: 'extension-wallet-home',
          profileId: 'profile-a',
          config: { apiKey: API_KEY, endpoint: ENDPOINT, appVersion: '13.0.0' },
        },
      },
    });

    expect(banner).toBeNull();
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
