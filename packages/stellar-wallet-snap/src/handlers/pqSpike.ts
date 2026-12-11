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
 * Experimental WPN-2717 spike entrypoint. Not part of the snap's user-facing
 * surface: it exists only to exercise @noble/post-quantum inside the real snap
 * runtime (SES compartment). Exposed twice: as a SIP-31 client request
 * (internal origin `metamask`) and as an RPC method for allowlisted dapp
 * origins (endowment:rpc, localhost test dapp only, POC branch).
 *
 * @param request - The JSON-RPC request. Accepts the method `pqSignMessage`
 * with optional params `{ message: string }`.
 * @returns `{ ok, publicKeyHex, signatureHex, verified }` on success, or
 * `{ ok: false, error }` when the spike fails.
 * @throws {MethodNotFoundError} If the method is not `pqSignMessage`.
 */
export async function pqSignMessage(request: JsonRpcRequest): Promise<Json> {
  if (request.method !== 'pqSignMessage') {
    throw ensureError(new MethodNotFoundError());
  }

  const params = request.params as { message?: unknown } | undefined;
  const messageText =
    typeof params?.message === 'string' && params.message !== ''
      ? params.message
      : PQ_SPIKE_MESSAGE;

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
    const message = new TextEncoder().encode(messageText);
    const signature = signMlDsa44(message, secretKey);
    const verified = verifyMlDsa44(signature, message, publicKey);

    return {
      ok: true,
      publicKeyHex: bytesToHex(publicKey),
      signatureHex: bytesToHex(signature),
      verified,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
