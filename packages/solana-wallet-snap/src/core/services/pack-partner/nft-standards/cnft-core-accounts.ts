/**
 * Snapshot comparison policy, enforced jointly with PackPartnerSigner.
 *
 * The snapshot and simulation are separate RPC reads. minContextSlot prevents an
 * older simulation, but does not make them atomic: unrelated transactions may
 * change shared accounts between reads. Compare security properties, allowing
 * only the reviewed differences below.
 *
 * - User USDC: canonical account, owner/authority, mint and exact confirmed net
 *   credit remain checked, including sponsored ATA creation. A concurrent user
 *   balance change still fails closed.
 * - Partner USDC: retain canonical account, mint and owner/authority checks.
 *   Ignore its shared balance delta; the authenticated transfer instruction and
 *   exact user credit already bind the refund amount.
 * - User SOL: retain account structure and the exact permitted network fee;
 *   sponsorship must debit zero user SOL.
 * - Partner SOL: retain signer/account-structure checks, but allow independent
 *   treasury balance changes. The partner funds the Bubblegum protocol fee.
 * - Compression tree: bind the asset to the tree/nonce and check the canonical
 *   compression-program owner and non-executable status. Do not download the
 *   large, mutable tree: canonical Bubblegum simulation verifies the leaf/proof.
 * - Tree configuration: retain the derived PDA, Bubblegum owner, non-executable
 *   status, discriminator, creator, delegate, capacity, flags, version and padding.
 *   Ignore only num_minted in data, since unrelated mints increment it. Lamports
 *   can change through protocol fees and independent fee collection.
 * - Core collection: retain its configured address, readonly privilege, Core
 *   owner, non-executable status, update authority, name, URI and every trailing
 *   plugin/registry byte. Ignore only num_minted/current_size in data, since
 *   unrelated mints/burns update them. Ignore independent lamport changes: the
 *   validated transaction cannot debit this readonly account.
 * - Every other account: require full account equality.
 *
 * The comparators below locate only the reviewed counters and reject unsupported
 * or truncated layouts. All other bytes, including plugin authorities/settings,
 * must match. Authority/configuration/plugin changes require a fresh request;
 * neither the confirmed refund nor the user's SOL fee cap is relaxed.
 *
 * @see https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/clients/js/src/generated/accounts/treeConfig.ts
 * @see https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/programs/bubblegum/program/src/state/mod.rs
 * @see https://github.com/metaplex-foundation/mpl-core/blob/main/clients/js/src/generated/types/collectionV1AccountData.ts
 * @see https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/programs/bubblegum/program/src/processor/transfer.rs
 */
import { getBase64Encoder, getU32Decoder } from '@solana/kit';
import type { ReadonlyUint8Array } from '@solana/kit';

/**
 * Compare every byte except a reviewed counter range, including trailing plugins.
 *
 * @param before - Original account bytes.
 * @param after - Simulated account bytes.
 * @param counterOffset - Start of the counters, in bytes.
 * @param counterSize - Size of the counters, in bytes.
 * @returns Whether all non-counter bytes are unchanged.
 */
function sameExceptCounters(
  before: ReadonlyUint8Array,
  after: ReadonlyUint8Array,
  counterOffset: number,
  counterSize: number,
): boolean {
  return (
    before.length === after.length &&
    before.every(
      (byte, offset) =>
        (offset >= counterOffset && offset < counterOffset + counterSize) ||
        byte === after[offset],
    )
  );
}

/**
 * Ignore only TreeConfig.num_minted (u64 at byte 80): unrelated mints can land
 * between the snapshot and simulation. Creator, delegate, capacity, flags,
 * version and padding must remain unchanged. The caller checks owner/executable.
 *
 * @see https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/clients/js/src/generated/accounts/treeConfig.ts
 * @param before - Original base64 account data.
 * @param after - Simulated base64 account data.
 * @returns Whether only the mint counter could have changed.
 */
export function sameCnftCoreTreeConfigData(
  before: string,
  after: string,
): boolean {
  const pre = getBase64Encoder().encode(before);
  const post = getBase64Encoder().encode(after);
  const discriminator = [122, 245, 175, 248, 171, 34, 0, 207];
  return (
    pre.length === 96 &&
    discriminator.every((byte, offset) => pre[offset] === byte) &&
    sameExceptCounters(pre, post, 80, 8)
  );
}

/**
 * Ignore CollectionV1.num_minted/current_size (two u32s after name and URI).
 * Concurrent mints/burns update these counters. Preserve the update authority,
 * strings and all trailing plugin/registry bytes, without interpreting plugins.
 * Bounds and the account key are checked before locating the counter range.
 *
 * @see https://github.com/metaplex-foundation/mpl-core/blob/main/clients/js/src/generated/types/collectionV1AccountData.ts
 * @param before - Original base64 account data.
 * @param after - Simulated base64 account data.
 * @returns Whether only the two collection counters could have changed.
 */
export function sameCnftCoreCollectionData(
  before: string,
  after: string,
): boolean {
  const pre = getBase64Encoder().encode(before);
  const post = getBase64Encoder().encode(after);
  // CollectionV1 key + update authority, followed by two Borsh strings.
  if (pre[0] !== 5) {
    return false;
  }
  let offset = 33;
  for (let field = 0; field < 2; field++) {
    if (offset + 4 > pre.length) {
      return false;
    }
    offset += 4 + getU32Decoder().decode(pre, offset);
  }
  return offset + 8 <= pre.length && sameExceptCounters(pre, post, offset, 8);
}
