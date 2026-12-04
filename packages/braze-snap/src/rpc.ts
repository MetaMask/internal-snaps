import type { OnClientRequestHandler } from '@metamask/snaps-sdk';
import { InvalidParamsError, MethodNotFoundError } from '@metamask/snaps-sdk';
import type { Struct } from '@metamask/superstruct';
import { validate } from '@metamask/superstruct';

import type { RawBrazeBanner } from './banners';
import {
  getBannerEventProperties,
  refreshBanners,
  toRawBrazeBanner,
} from './banners';
import { BANNER_CUSTOM_EVENTS, SESSION_TIMEOUT_SECONDS } from './constants';
import { withBraze } from './runtime';
import { getAppliedLanguage, setAppliedLanguage } from './storage';
import type {
  GetBannerParams,
  LogBannerInteractionParams,
  SyncUserParams,
} from './structs';
import {
  GetBannerParamsStruct,
  LogBannerInteractionParamsStruct,
  SyncUserParamsStruct,
} from './structs';

export const BrazeMethod = {
  SyncUser: 'syncUser',
  GetBanner: 'getBanner',
  LogBannerInteraction: 'logBannerInteraction',
} as const;

export type SyncUserResult = {
  flushed: boolean;
};

export type LogBannerInteractionResult = {
  logged: boolean;
  flushed: boolean;
};

const SESSION_TIMEOUT_MS = SESSION_TIMEOUT_SECONDS * 1_000;

/**
 * Validate request params against a struct.
 *
 * @param params - The request params.
 * @param struct - The struct to validate against.
 * @returns The validated params.
 * @throws {InvalidParamsError} If the params are invalid.
 */
function validateParams<Params>(
  params: unknown,
  struct: Struct<Params>,
): Params {
  const [error, value] = validate(params, struct);
  if (error) {
    throw new InvalidParamsError(error.message) as Error;
  }
  return value;
}

/**
 * Identify the device as the given Braze user. Changes the user only when it
 * differs from the current one, sets the language when it changed or when the
 * tracked session window expired (so a new session re-asserts the device's
 * language if another device changed it), then flushes.
 *
 * @param params - The validated params.
 * @param params.profileId - The canonical profile ID of the user.
 * @param params.language - The language the user chose in MetaMask, as an ISO
 * 639-1 code. Left unchanged in Braze when omitted.
 * @param params.config - The Braze config.
 * @returns Whether the flush completed without network/backend failure.
 */
async function syncUser({
  profileId,
  language,
  config,
}: SyncUserParams): Promise<SyncUserResult> {
  return withBraze(config, async (sdk, flush) => {
    const now = Date.now();
    const currentUserId = sdk.getUser()?.getUserId() ?? null;
    const applied = getAppliedLanguage();
    const isActiveLanguageSession =
      applied?.profileId === profileId &&
      applied.language === language &&
      now < applied.sessionExpiresAt;

    let appliedInThisCall = false;
    const setLanguage = (): void => {
      if (language !== undefined && !isActiveLanguageSession) {
        appliedInThisCall = Boolean(sdk.getUser()?.setLanguage(language));
      }
    };

    if (currentUserId === null) {
      // Queue before changeUser so initial identification promotes the
      // anonymous attribute and sends session start + language together.
      setLanguage();
    }
    if (currentUserId !== profileId) {
      sdk.changeUser(profileId);
    }
    if (currentUserId !== null) {
      setLanguage();
    }

    const flushed = await flush();
    if (
      flushed &&
      language !== undefined &&
      (isActiveLanguageSession || appliedInThisCall)
    ) {
      setAppliedLanguage({
        profileId,
        language,
        sessionExpiresAt: now + SESSION_TIMEOUT_MS,
      });
    }

    return { flushed };
  });
}

/**
 * Refresh banners for `placementId` and return the plain fields for the
 * active banner if the SDK is identified as `profileId`.
 *
 * @param params - The validated params.
 * @param params.placementId - The banner placement ID.
 * @param params.profileId - Expected canonical profile ID.
 * @param params.config - The Braze config.
 * @returns The sanitized banner, or `null`.
 */
async function getBanner({
  placementId,
  profileId,
  config,
}: GetBannerParams): Promise<RawBrazeBanner | null> {
  return withBraze(config, async (sdk) => {
    if ((sdk.getUser()?.getUserId() ?? null) !== profileId) {
      return null;
    }

    await refreshBanners(sdk, placementId);
    return toRawBrazeBanner(sdk.getBanner(placementId));
  });
}

/**
 * Log an impression, click, or dismissal on the active banner for
 * `placementId`, emit the matching custom event for non-control banners when
 * accepted by the SDK, and flush.
 *
 * @param params - The validated params.
 * @param params.placementId - The banner placement ID.
 * @param params.bannerId - Expected banner ID.
 * @param params.profileId - Expected canonical profile ID.
 * @param params.interaction - The banner interaction type.
 * @param params.config - The Braze config.
 * @returns Whether the interaction was logged and flushed.
 */
async function logBannerInteraction({
  placementId,
  bannerId,
  profileId,
  interaction,
  config,
}: LogBannerInteractionParams): Promise<LogBannerInteractionResult> {
  return withBraze(config, async (sdk, flush) => {
    if ((sdk.getUser()?.getUserId() ?? null) !== profileId) {
      return { logged: false, flushed: false };
    }

    const banner = sdk.getBanner(placementId);
    if (!banner || banner.id !== bannerId) {
      return { logged: false, flushed: false };
    }

    let logged: boolean;
    if (interaction === 'impression') {
      logged = Boolean(sdk.logBannerImpressions([placementId]));
    } else if (interaction === 'click') {
      logged = Boolean(sdk.logBannerClick(banner));
    } else {
      logged = Boolean(sdk.dismissBanner(banner));
    }

    if (!logged) {
      return { logged: false, flushed: false };
    }

    const eventProperties = getBannerEventProperties(banner);
    if (eventProperties && !banner.isControl) {
      sdk.logCustomEvent(BANNER_CUSTOM_EVENTS[interaction], eventProperties);
    }

    return { logged: true, flushed: await flush() };
  });
}

export const onClientRequest: OnClientRequestHandler = async ({ request }) => {
  switch (request.method) {
    case BrazeMethod.SyncUser:
      return syncUser(validateParams(request.params, SyncUserParamsStruct));

    case BrazeMethod.GetBanner:
      return getBanner(validateParams(request.params, GetBannerParamsStruct));

    case BrazeMethod.LogBannerInteraction:
      return logBannerInteraction(
        validateParams(request.params, LogBannerInteractionParamsStruct),
      );

    default:
      throw new MethodNotFoundError() as Error;
  }
};
