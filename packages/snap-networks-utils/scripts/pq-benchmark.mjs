// WPN-2717 spike benchmark: times keygen, sign and verify for the candidate
// post-quantum schemes on Node. Node timings approximate the extension iframe
// runtime only; in-snap timing is out of scope for this spike.
// Run: yarn workspace @metamask/snap-networks-utils exec node scripts/pq-benchmark.mjs
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  slh_dsa_sha2_128s,
  slh_dsa_shake_128s,
} from '@noble/post-quantum/slh-dsa.js';

const RUNS = 30;
// Fixed seeds so runs are comparable across invocations.
const MESSAGE = new TextEncoder().encode('WPN-2717 benchmark message');

const schemes = [
  {
    name: 'ml_dsa44',
    seed: new Uint8Array(32).fill(1),
    impl: ml_dsa44,
    sign: (keys, message) =>
      ml_dsa44.sign(message, keys.secretKey, { extraEntropy: false }),
    verify: (keys, message, sig) =>
      ml_dsa44.verify(sig, message, keys.publicKey),
  },
  {
    name: 'slh_dsa_sha2_128s',
    seed: new Uint8Array(48).fill(2),
    impl: slh_dsa_sha2_128s,
    sign: (keys, message) => slh_dsa_sha2_128s.sign(message, keys.secretKey),
    verify: (keys, message, sig) =>
      slh_dsa_sha2_128s.verify(sig, message, keys.publicKey),
  },
  {
    name: 'slh_dsa_shake_128s',
    seed: new Uint8Array(48).fill(3),
    impl: slh_dsa_shake_128s,
    sign: (keys, message) => slh_dsa_shake_128s.sign(message, keys.secretKey),
    verify: (keys, message, sig) =>
      slh_dsa_shake_128s.verify(sig, message, keys.publicKey),
  },
];

function stats(durations) {
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  return { median, p95 };
}

function timeOp(fn) {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

console.log(`node ${process.version}, ${RUNS} runs per operation`);
console.log('| scheme | keygen median (ms) | keygen p95 (ms) | sign median (ms) | sign p95 (ms) | verify median (ms) | verify p95 (ms) |');
console.log('| --- | --- | --- | --- | --- | --- | --- |');

for (const scheme of schemes) {
  // Warmup so JIT state is comparable across schemes.
  const warmKeys = scheme.impl.keygen(scheme.seed);
  const warmSig = scheme.sign(warmKeys, MESSAGE);
  scheme.verify(warmKeys, MESSAGE, warmSig);

  const keygen = [];
  const sign = [];
  const verify = [];
  let keys = warmKeys;
  let sig = warmSig;
  for (let i = 0; i < RUNS; i += 1) {
    keygen.push(timeOp(() => (keys = scheme.impl.keygen(scheme.seed))));
    sign.push(timeOp(() => (sig = scheme.sign(keys, MESSAGE))));
    verify.push(timeOp(() => scheme.verify(keys, MESSAGE, sig)));
  }

  const k = stats(keygen);
  const s = stats(sign);
  const v = stats(verify);
  console.log(
    `| ${scheme.name} | ${k.median.toFixed(2)} | ${k.p95.toFixed(2)} | ${s.median.toFixed(2)} | ${s.p95.toFixed(2)} | ${v.median.toFixed(2)} | ${v.p95.toFixed(2)} |`,
  );
}
