import {
  deriveMlDsa44Keys,
  signMlDsa44,
  verifyMlDsa44,
} from '@metamask/snap-networks-utils';
import { MethodNotFoundError } from '@metamask/snaps-sdk';
import { bytesToHex, ensureError, hexToBytes } from '@metamask/utils';
import type { Json, JsonRpcRequest } from '@metamask/utils';

import { STELLAR_CURVE, STELLAR_DERIVATION_PATH_PREFIX } from '../constants';
import { StellarSnapException } from '../utils/errors';
import { getBip32Entropy } from '../utils/snap';

const PQ_SPIKE_MESSAGE = 'WPN-2717 spike message';

/**
 * Experimental WPN-2717 spike entrypoint, registered as a SIP-31 client
 * request (no endowment needed, internal origin `metamask` only). Not part of
 * the snap's user-facing surface: it exists only to exercise
 * @noble/post-quantum inside the real snap runtime (SES compartment).
 *
 * @param request - The JSON-RPC request. Accepts the method `pqSpike` with no
 * params.
 * @returns `{ ok, publicKeyHex, verified }` on success, or `{ ok: false,
 * error }` when the spike fails.
 * @throws {MethodNotFoundError} If the method is not `pqSpike`.
 */
export async function pqSpike(request: JsonRpcRequest): Promise<Json> {
  if (request.method !== 'pqSpike') {
    throw ensureError(new MethodNotFoundError());
  }

  try {
    // Reuses the snap's existing entropy permission (m/44'/148', ed25519).
    const node = await getBip32Entropy({
      path: STELLAR_DERIVATION_PATH_PREFIX.split('/'),
      curve: STELLAR_CURVE,
    });
    if (!node.privateKey) {
      throw new StellarSnapException(
        'Entropy node is missing private key material',
      );
    }

    const entropy = hexToBytes(node.privateKey);
    const { publicKey, secretKey } = deriveMlDsa44Keys(entropy);
    const message = new TextEncoder().encode(PQ_SPIKE_MESSAGE);
    const signature = signMlDsa44(message, secretKey);
    const verified = verifyMlDsa44(signature, message, publicKey);

    return {
      ok: true,
      publicKeyHex: bytesToHex(publicKey),
      verified,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
