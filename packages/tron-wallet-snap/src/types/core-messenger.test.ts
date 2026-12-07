import { TRON_WALLET_SNAP_MESSENGER_NAMESPACE } from './core-messenger';

describe('core-messenger', () => {
  it('exposes the Tron wallet snap messenger namespace', () => {
    expect(TRON_WALLET_SNAP_MESSENGER_NAMESPACE).toBe('TronWalletSnap');
  });
});
