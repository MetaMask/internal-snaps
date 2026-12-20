// This standalone testnet check runs in Node, not in the Snap sandbox.
/* oxlint-disable import/no-nodejs-modules */

import {
  Address,
  authorizeEntry,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
// Testnet only. Uses fresh, disposable keys; never use a wallet recovery phrase here.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const wasm = await readFile(
  new URL(
    'target/wasm32v1-none/release/pq_contract_account.wasm',
    import.meta.url,
  ),
);
const server = new rpc.Server('https://soroban-testnet.stellar.org', {
  timeout: 30_000,
});
const payer = Keypair.random();
const { publicKey, privateKey } = generateKeyPairSync('ml-dsa-44');
const { privateKey: wrongKey } = generateKeyPairSync('ml-dsa-44');

const funding = await fetch(
  `https://friendbot.stellar.org/?addr=${payer.publicKey()}`,
  { signal: AbortSignal.timeout(30_000) },
);
if (!funding.ok) {
  throw new Error(
    `Friendbot refused funding (${funding.status}): ${await funding.text()}`,
  );
}

async function build(operation) {
  return new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
}

async function submit(transaction) {
  transaction.sign(payer);
  const sent = await server.sendTransaction(transaction);
  assert.equal(
    sent.status,
    'PENDING',
    `Submission: ${sent.status} ${sent.errorResult?.toXdr('base64') ?? ''}`,
  );
  const result = await server.pollTransaction(sent.hash, { attempts: 20 });
  assert.equal(
    result.status,
    'SUCCESS',
    `Transaction ${sent.hash}: ${result.status}`,
  );
  return result;
}

const upload = await submit(
  await server.prepareTransaction(
    await build(Operation.uploadContractWasm({ wasm })),
  ),
);
const deploy = await submit(
  await server.prepareTransaction(
    await build(
      Operation.createCustomContract({
        address: Address.fromString(payer.publicKey()),
        wasmHash: upload.returnValue.bytes.toBytes(),
        salt: randomBytes(32),
        constructorArgs: [
          xdr.ScVal.scvBytes(publicKey.export({ format: 'raw-public' })),
        ],
      }),
    ),
  ),
);
const address = Address.fromScVal(deploy.returnValue);
const contract = new Contract(address.toString());
const operation = contract.call('prove');
const unsigned = await build(operation);
const discovery = await server.simulateTransaction(
  unsigned,
  undefined,
  'record',
);
assert.ok(
  rpc.Api.isSimulationSuccess(discovery),
  `Auth discovery failed: ${discovery.error}`,
);
assert.equal(
  discovery.result?.auth.length,
  1,
  'Expected exactly one auth entry',
);
const [entry] = discovery.result.auth;

async function buildSignedInvocation(key) {
  const auth = await authorizeEntry(
    entry,
    async (_preimage, payload) => ({
      signatureScVal: xdr.ScVal.scvBytes(sign(null, payload, key)),
    }),
    discovery.latestLedger + 100,
    Networks.TESTNET,
    address.toString(),
  );
  const { func } = unsigned.operations[0];
  return build(Operation.invokeHostFunction({ func, auth: [auth] }));
}

const invalid = await server.simulateTransaction(
  await buildSignedInvocation(wrongKey),
  undefined,
  'enforce',
);
assert.ok(
  rpc.Api.isSimulationError(invalid),
  'Signature from the wrong key must fail',
);
// Soroban exposes failures in the custom account hook as authorization errors.
assert.match(invalid.error, /Auth, InvalidAction/u);
console.log(`Wrong-key signature rejected: ${invalid.error.split('\n')[0]}`);

const valid = await submit(
  await server.prepareTransaction(await buildSignedInvocation(privateKey)),
);
assert.equal(valid.returnValue.b, true);
console.log(`Contract: ${address.toString()}`);
console.log(`Valid signature accepted on testnet: ${valid.txHash}`);
