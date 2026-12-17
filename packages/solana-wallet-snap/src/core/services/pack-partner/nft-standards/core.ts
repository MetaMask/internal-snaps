import {
  AccountRole,
  getAddressDecoder,
  getStructDecoder,
  getU8Decoder,
} from '@solana/kit';
import type {
  AccountMeta,
  Address,
  Instruction,
  ReadonlyUint8Array,
} from '@solana/kit';

import { requireValid } from '../requireValid';
import { CORE_PROGRAM_ADDRESS } from './programs';

// AssetV1 and Collection authority layouts from the Metaplex Core SDK:
// https://github.com/metaplex-foundation/mpl-core/blob/main/clients/js/src/generated/accounts/assetV1.ts
// https://github.com/metaplex-foundation/mpl-core/blob/main/clients/js/src/generated/types/baseUpdateAuthority.ts
// Decode only the fixed ownership prefix. Metadata and plugin records follow it.
const assetOwnershipDecoder = getStructDecoder([
  ['key', getU8Decoder()],
  ['owner', getAddressDecoder()],
  ['updateAuthority', getU8Decoder()],
  ['collection', getAddressDecoder()],
]);

/**
 * Validate the narrowly supported Metaplex Core buyback transfer.
 *
 * Compression, optional programs, and additional plugin accounts are rejected.
 * This prevents the user's signature from authorizing a broader Core operation.
 *
 * @see https://github.com/metaplex-foundation/mpl-core/blob/main/clients/js/src/generated/instructions/transferV1.ts
 * @param instruction - Decompiled instruction with transaction-wide privileges.
 * @param user - Address of the account signing the buyback.
 * @param assetAddress - Expected Core asset address from the confirmed buyback.
 * @param provider - Authenticated Pack Partner signer for the selected network.
 * @param feePayer - Transaction fee payer already checked against the user and provider.
 * @param collection - Required collection from the selected network config.
 * @returns The presigned recipient, for checking simulated ownership.
 */
export function validateCoreTransfer(
  instruction: Instruction,
  user: Address,
  assetAddress: Address,
  provider: Address,
  feePayer: Address,
  collection: Address,
): Address {
  const { accounts, data, programAddress } = instruction;
  if (
    programAddress !== CORE_PROGRAM_ADDRESS ||
    data?.length !== 2 ||
    data[0] !== 14 ||
    data[1] !== 0 ||
    accounts?.length !== 7
  ) {
    requireValid(false, 'Unsupported Pack Partner Core transfer.');
  }

  // The trusted presigner chooses the inventory wallet. Keep it distinct
  // from every other account in the transfer, including the user.
  const recipient = accounts[4]?.address;
  if (
    !recipient ||
    accounts.some(
      (account, index) => index !== 4 && account.address === recipient,
    )
  ) {
    requireValid(false, 'Unexpected Pack Partner NFT recipient.');
  }

  // Decompiled instructions expose transaction-wide roles: the fee payer is
  // writable even when this instruction only requires its signing authority.
  const userRole =
    feePayer === user
      ? AccountRole.WRITABLE_SIGNER
      : AccountRole.READONLY_SIGNER;
  const expectedAccounts: readonly AccountMeta[] = [
    { address: assetAddress, role: AccountRole.WRITABLE },
    { address: collection, role: AccountRole.READONLY },
    { address: provider, role: AccountRole.WRITABLE_SIGNER },
    { address: user, role: userRole },
    { address: recipient, role: AccountRole.READONLY },
    // Core uses its own program address as the omitted optional account sentinel.
    { address: CORE_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: CORE_PROGRAM_ADDRESS, role: AccountRole.READONLY },
  ];
  if (
    expectedAccounts.some(
      (expected, index) =>
        accounts[index]?.address !== expected.address ||
        accounts[index]?.role !== expected.role,
    )
  ) {
    requireValid(false, 'Unexpected Pack Partner Core transfer accounts.');
  }

  return recipient;
}

/**
 * Verify the owner and verified collection of an uncompressed Core asset.
 *
 * The caller must independently verify the RPC account is owned by Core. The
 * same decoder is used on pre- and post-simulation data, with the expected owner
 * changed to the validated transfer recipient for the latter.
 *
 * @param data - Account bytes from the trusted RPC.
 * @param expectedOwner - The user before transfer or inventory after transfer.
 * @param expectedCollection - Required collection from the selected network config.
 */
export function validateCoreAsset(
  data: ReadonlyUint8Array,
  expectedOwner: Address,
  expectedCollection: Address,
): void {
  requireValid(
    data.length >= assetOwnershipDecoder.fixedSize,
    'Truncated Core asset',
  );
  const asset = assetOwnershipDecoder.decode(data);
  if (
    asset.key !== 1 ||
    asset.owner !== expectedOwner ||
    asset.updateAuthority !== 2 ||
    asset.collection !== expectedCollection
  ) {
    requireValid(false, 'Unexpected Pack Partner NFT ownership or collection.');
  }
}
