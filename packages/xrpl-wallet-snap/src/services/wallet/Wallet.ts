import { secp256k1 } from '@noble/curves/secp256k1';
import { sha512 } from '@noble/hashes/sha512';
import { sign as xrplSignFn } from 'ripple-keypairs';
import { Wallet as XrplWallet } from 'xrpl';
import type { Transaction as XrplTransaction } from 'xrpl';

import { bufferToUint8Array } from '../../utils/buffer';
import { SignMessageException, SignTransactionException } from './exceptions';

/** XRPL secp256k1 private keys are hex with a leading `00` algorithm byte. */
const SECP256K1_PRIVATE_KEY_PREFIX = '00';

/**
 * First 256 bits of SHA-512 — the message digest XRPL secp256k1 signing uses.
 *
 * @param message - Raw message bytes (UTF-8 for {@link Wallet.signMessage}).
 * @returns 32-byte SHA-512Half digest.
 * @see https://xrpl.org/docs/concepts/transactions/transaction-common-fields#signing
 */
function sha512Half(message: Uint8Array): Uint8Array {
  return sha512(message).subarray(0, 32);
}

/**
 * Whether the XRPL private key hex is ed25519 (`ED…`).
 *
 * @param privateKey - Prefixed XRPL private-key hex.
 * @returns `true` for ed25519 keys.
 */
function isEd25519PrivateKey(privateKey: string): boolean {
  return privateKey.startsWith('ED');
}

/**
 * 32-byte secp256k1 private key hex without the XRPL `00` prefix.
 *
 * @param privateKey - XRPL private-key hex (`00` + 32 bytes, or bare 32 bytes).
 * @returns 64-character hex private key.
 */
function normalizeSecp256k1PrivateKeyHex(privateKey: string): string {
  if (
    privateKey.length === 66 &&
    privateKey.startsWith(SECP256K1_PRIVATE_KEY_PREFIX)
  ) {
    return privateKey.slice(2);
  }
  if (privateKey.length === 64) {
    return privateKey;
  }
  throw new Error('Invalid secp256k1 private key');
}

/**
 * Handle over an xrpl.js wallet: transaction signing and private-key export.
 */
export class Wallet {
  readonly #signer: XrplWallet;

  constructor(signer: XrplWallet) {
    this.#signer = signer;
  }

  /**
   * The XRPL classic account address.
   *
   * @returns Classic address (`r…`).
   */
  get address(): string {
    return this.#signer.classicAddress;
  }

  /**
   * The XRPL private key hex.
   *
   * Used by keyring `exportAccount`.
   *
   * @returns Prefixed private-key hex.
   */
  get secret(): string {
    return this.#signer.privateKey;
  }

  /**
   * Signs the given transaction with this wallet's signer.
   *
   * @param tx - The transaction to sign.
   * @returns Signed transaction blob and hash.
   * @throws {SignTransactionException} If Xrpl SDK signing fails (details are not exposed).
   */
  signTransaction(tx: XrplTransaction): {
    signedTransaction: string;
    hash: string;
  } {
    try {
      // Allow to sign any transaction even if it is not initiated by this wallet
      const signedTxn = this.#signer.sign(tx);
      return {
        signedTransaction: signedTxn.tx_blob,
        hash: signedTxn.hash,
      };
    } catch {
      throw new SignTransactionException();
    }
  }

  /**
   * Signs the given UTF-8 message with the wallet private key.
   *
   * secp256k1 signatures are **compact** (64 bytes / 128 hex chars), matching
   * proof-of-ownership response structs. `ripple-keypairs` returns DER for
   * secp (70–72 bytes); we use `@noble/curves` with SHA-512Half instead.
   * ed25519 keeps `ripple-keypairs` (already 64-byte signatures).
   *
   * @param message - The UTF-8 message to sign.
   * @param encode - Encoding for the returned signature. Defaults to `'hex'`.
   * @returns The signature as hex or base64.
   * @throws {SignMessageException} If signing fails (details are not exposed).
   */
  signMessage(message: string, encode: 'hex' | 'base64' = 'hex'): string {
    try {
      const messageBytes = bufferToUint8Array(message, 'utf8');
      const { privateKey } = this.#signer;

      if (isEd25519PrivateKey(privateKey)) {
        const signatureHex = xrplSignFn(
          messageBytes.toString('hex'),
          privateKey,
        );
        return bufferToUint8Array(signatureHex, 'hex').toString(encode);
      }

      const digest = sha512Half(messageBytes);
      const privateKeyBytes = bufferToUint8Array(
        normalizeSecp256k1PrivateKeyHex(privateKey),
        'hex',
      );
      const signature = secp256k1.sign(digest, privateKeyBytes, {
        lowS: true,
        prehash: false,
      });
      return bufferToUint8Array(signature.toCompactRawBytes()).toString(encode);
    } catch {
      throw new SignMessageException();
    }
  }
}
