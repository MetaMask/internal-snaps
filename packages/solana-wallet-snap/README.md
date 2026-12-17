# Solana Wallet Snap

This package contains the source code for the Solana Wallet Snap - a MetaMask Snap that enables Solana blockchain functionality directly within your MetaMask wallet. The Snap allows users to:

- Create and manage Solana accounts
- View SOL and SPL token balances
- Sign messages and transactions
- Send and receive transactions
- Connect to Solana dApps

The Snap uses the MetaMask Snaps SDK and `@solana/kit` for blockchain interactions.

![Hero Illustration](./docs/hero.png)

## Installation

```bash
npm install @metamask/solana-wallet-snap
# or
yarn add @metamask/solana-wallet-snap
```

## Configuration

Copy `.env.sample` to `.env` and configure it as needed.

## Pack Partner signing (MetaMask client only)

`signPackPartnerBuy` signs a pack purchase. `signPackPartnerBuyback` signs the sale of a Bubblegum V2 compressed NFT (`cnft-core`), Metaplex Core asset (`core`) or Token Metadata NFT (`nft` or `pnft`) for an exact USDC refund. Both add the selected account's signature to a Pack Partner presigned transaction. They are available only through `onClientRequest` and return `{ signedTransaction, signature }` (base64 wire bytes and the base58 first signature). Mobile handles confirmation and broadcasting.

The client handler validates the request and resolves the keyring account. `WalletService` delegates to the stateless `PackPartnerSigner`, which uses the existing `SolanaConnection`, codecs and key derivation. It does not fetch offers, keep a purchase journal or expose a balance API.

### Request and Mobile responsibilities

Both methods require these fields. Unknown fields are rejected.

| Field            | Contract                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `accountId`      | Existing keyring account whose scopes include the requested network.                                          |
| `scope`          | Mainnet or Devnet Solana CAIP-2 scope. Testnet, Localnet and unknown scopes are rejected.                     |
| `transaction`    | Canonical base64 wire transaction with a valid partner presignature and no user signature.                    |
| `context.amount` | Positive u64 integer string in USDC base units (six decimals); no floating-point numbers or policy overrides. |

A buyback also requires `context.assetAddress` (the selected asset ID) and `context.expectedStandard` (`core`, `nft`, `pnft` or `cnft-core`). The request validator rejects unsupported labels, including `unknown`; the signer verifies the corresponding NFT transfer before signing.

Mobile confirms the purchase price or buyback refund in USDC base units, selects the matching API/network, submits the signed response and owns recovery. Guard failure must never fall back to another signer. A purchase signs only the USDC payment: Pack Partner selects and delivers the NFT later through `openPack`, which the Snap cannot guarantee. Mobile's current opening request passes only the memo; a future `altPlayerAddress` must remain absent or equal the confirmed wallet. Balance reads remain in Mobile, through the asset controller on mainnet and asset API client on devnet.

### Network policy and invariants

Mainnet and Devnet use the same validation code and separate hardcoded `PACK_PARTNER_NETWORK_CONFIGS` policies. The Snap selects the trusted signers, memo programs, USDC mint and buyback collection. The caller cannot override them. The `cnft-core` profile is configured on both networks. An unconfigured network fails before RPC access or key derivation. Devnet uses the test mint `Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr`, not mainnet USDC.

- Signer and memo-program allowlists rotate independently. Exactly two signatures are required: the user and one configured partner. The partner must have signed the exact message; all payment accounts are tied to that authenticated signer.
- Exactly one USDC transfer moves the confirmed amount between the user's and partner's canonical token accounts. The user pays for a purchase and receives the refund on a buyback. The Snap checks the authority, configured mint and simulated balance change. All profiles require SPL `TransferChecked` with six decimals. Unchecked `Transfer` refunds are rejected.
- Inventory wallets vary across buybacks. The verified presignature binds the destination to the exact message. The Snap trusts the partner to choose that wallet and does not independently verify who controls it.
- The network fee payer may be the user or partner. When the user pays, network and priority fees must total at most `PACK_PARTNER_MAX_FEE` (100,000 lamports, 0.0001 SOL). When the partner pays, the Snap skips the fee quote and verifies that the user spends zero SOL. A sponsored user need not hold SOL.
- The signer accepts only legacy and v0 messages and preserves their original bytes. v1 is rejected before account reads, simulation or key derivation: its message-level compute budget requires dedicated validation that this guard does not implement. A successful simulation on the selected cluster is required.
- The shared instruction allowlist covers payment, memo and compute budget. A buyback additionally requires the reviewed NFT transfer and may include idempotent creation of the user's USDC account at the partner's expense. Extra transfers, authority changes, unexpected accounts and address lookup tables are rejected.
- The exact presigned message must simulate successfully with complete account snapshots and an unexpired blockhash. No blockhash replacement is performed. Only then is the private key derived and the unchanged message signed.
- Shared partner SOL/USDC balances can change between independent reads. The authenticated transfer and exact user delta prove the amount; token ownership and authority remain checked. The compressed transfer may also update its Merkle tree and the protocol's fee accumulator as described below. All other accounts must remain unchanged.

The private orchestrator runs `#prepareTransaction`, `#validateInstructions`, `#simulateTransaction`, `#validateEffects`, then `#signTransaction`. No stage is exposed separately. RPC, simulation or guard failures cannot return signed bytes.

### Token Metadata buybacks

Mainnet supports classic (`nft`) and programmable (`pnft`) NFTs. Both require one Token Metadata `TransferV1`, a verified collection, the selected mint with supply one and zero decimals, and closure of the user's emptied token account to the partner. The presigned recipient's canonical token account must receive exactly one token. The programmable profile also verifies the edition and both token records, including the record derived from that destination account. Neither profile is enabled on Devnet.

The pNFT profile requires the [Metaplex Foundation Rule Set](https://www.metaplex.com/docs/smart-contracts/token-auth-rules/mplx-rule-sets) at index 16 of `TransferV1`. The Snap pins the address for mainnet and verifies that the account is read-only, non-executable, owned by Token Auth Rules and unchanged during simulation. Metaplex manages the rules at that address.

The [December 2026 pNFT buyback](https://explorer.solana.com/tx/pcKyo8NAF2pdAGzSr86f3GaGmzwRSyTJ9S2vNUSBt88Zb3aqkbRS8FTL7T6YxJbSF7Bp68YhTtpEBDfHx9W7HKx) includes a partner-funded `CreateIdempotent` for the user's USDC account. As with other buybacks, this instruction is optional and may appear at most once, even if the account already exists. The February fixture without a rule set is rejected before RPC. Mocked RPC tests cover the simulated effects, including refunds to new and existing USDC accounts.

### Metaplex Core buybacks

The mainnet-only `core` profile accepts one uncompressed transfer to the inventory wallet selected by the partner. The asset must belong to the configured collection and move from the user to that distinct recipient in simulation without losing lamports. The readonly collection uses the same counter checks as Bubblegum V2. The historical transaction tests verify two mainnet presignatures and instruction layouts up to the RPC snapshot.

### Bubblegum V2 buybacks

The `cnft-core` validator checks one `transferV2` instruction. It derives the asset ID from the tree and leaf nonce, requires the selected user as owner, and checks the Core collection against the network profile. The partner presignature binds the recipient. The delegate must be the user or the protocol's omitted-delegate sentinel. Frozen, nontransferable and unknown flags are rejected.

The Snap reads the Merkle tree's program owner without downloading its data. During simulation, the canonical Bubblegum program verifies the Merkle proof and replaces the leaf. The tree configuration and collection must retain their program owner and remain non-executable. The account-by-account comparison policy, lamport exceptions and Metaplex sources are documented at the top of [`cnft-core-accounts.ts`](src/core/services/pack-partner/nft-standards/cnft-core-accounts.ts). The partner pays Bubblegum's 6,000-lamport transfer fee regardless of who pays the Solana network fee. Only the user's own network fee counts toward the user cap.

See the [Bubblegum V2 FAQ](https://www.metaplex.com/docs/smart-contracts/bubblegum-v2/faq), [transfer instruction](https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/clients/js/src/generated/instructions/transferV2.ts) and [protocol fee](https://github.com/metaplex-foundation/mpl-bubblegum/blob/main/programs/bubblegum/program/src/state/collect.rs).

### Tests and maintenance

`PackPartnerSigner.buy.test.ts` covers valid purchases, both fee payers, sponsorship without SOL, amount binding, network isolation and rotation, malformed instructions, simulation failures and unexpected effects. `PackPartnerSigner.buyback.cnft-core.test.ts` covers the paired NFT transfer and exact refund, user-paid and sponsored fees, optional USDC account creation and simulated effects. `nft-standards/cnft-core.test.ts` covers the instruction layout and account restrictions. Client-handler and entrypoint tests cover required parameters, account scope and refusal through dapp/keyring/multichain entrypoints.

`PackPartnerSigner.historical-transactions.test.ts` checks authentic purchases and a [Devnet compressed NFT buyback](https://explorer.solana.com/tx/GWqYLJgJxmhK9jb1zKm9wSKp4sSLv25UK5u1QxxVfy33CmFjSfzmoeWzvXdf66igfMMAjNzWkno5bUdhTewk1wG?cluster=devnet) up to the first account-snapshot request. It does not replay historical chain state. Full signing tests use synthetic keys and mocked RPC; no live purchase is made.

```bash
yarn workspace @metamask/solana-wallet-snap exec vitest run src/core/services/pack-partner src/core/handlers/onClientRequest/ClientRequestHandler.packPartner.test.ts src/packPartner.test.ts
```

`PackPartnerSigner.buyback.cnft-core-mainnet.test.ts` validates an authentic [Mainnet Bubblegum V2 buyback with a 144 USDC `TransferChecked` refund](https://explorer.solana.com/tx/LiJvjyLyQUrdnki892RN4TgZRaVZkRDixLh61AzcsoFLyJd1iMpNxUbf5UM4wgR6g54gM2jPeghHnbvLpW6dn73) through instruction and effect validation, stopping at private-key derivation. The fixture retains the original partner signature and uses the real mainnet policy. SOL/token balances come from transaction metadata; token account layouts and simulation responses are reconstructed, and shared account data was fetched later. This is a deterministic guard regression test, not a replay of the historical Solana bank or a fresh mainnet simulation. No wallet key is available and no transaction is broadcast.

Full-package validation uses the package test suite, TypeScript, lint and changelog checks. Never lower coverage thresholds to accommodate a guard change. Before enabling another network or transaction format, review its anchors and authentic transactions, add positive/adversarial tests and synchronize the contract with Mobile.

## Running the snap locally

```bash
yarn start
```

## Contributing

This package is part of the Internal Snaps monorepo. See the [contribution processes](../../docs/processes/) for development, testing, building, and release instructions.
