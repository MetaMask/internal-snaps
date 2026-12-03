import type {
  Address,
  Amount,
  FeeRate,
  Network,
  OutPoint,
  Psbt,
  Recipient,
  ScriptBuf,
  TxBuilder,
} from '@metamask/bitcoindevkit';
import * as BitcoinDevKit from '@metamask/bitcoindevkit';
import { TxOrdering } from '@metamask/bitcoindevkit';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import { ValidationError } from '../entities';
import { BdkTxBuilderAdapter } from './BdkTxBuilderAdapter';

const setupTest = (): {
  adapter: BdkTxBuilderAdapter;
  builder: MockProxy<TxBuilder>;
} => {
  const builder = mock<TxBuilder>();
  builder.add_recipient.mockReturnValue(builder);
  builder.fee_rate.mockReturnValue(builder);
  builder.drain_wallet.mockReturnValue(builder);
  builder.drain_to.mockReturnValue(builder);
  builder.unspendable.mockReturnValue(builder);
  builder.ordering.mockReturnValue(builder);

  const network: Network = 'bitcoin';

  return {
    adapter: new BdkTxBuilderAdapter(builder, network),
    builder,
  };
};

describe('BdkTxBuilderAdapter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(BitcoinDevKit, 'Recipient').mockImplementation(function (
      scriptPubkey: ScriptBuf,
      amount: Amount,
    ) {
      const recipient = mock<Recipient>();
      Object.defineProperty(recipient, 'script_pubkey', {
        configurable: true,
        value: scriptPubkey,
      });
      Object.defineProperty(recipient, 'amount', {
        configurable: true,
        value: amount,
      });
      return recipient;
    });
  });

  describe('addRecipient', () => {
    it('parses the address and amount and adds the recipient to the builder', () => {
      const { adapter, builder } = setupTest();
      const scriptPubkey = mock<ScriptBuf>();
      const amount = mock<Amount>({ to_sat: () => 1500n });
      vi.spyOn(BitcoinDevKit.Address, 'from_string').mockReturnValue(
        mock<Address>({ script_pubkey: scriptPubkey }),
      );
      vi.spyOn(BitcoinDevKit.Amount, 'from_sat').mockReturnValue(amount);

      const result = adapter.addRecipient('1500', 'bc1qrecipient');

      expect(BitcoinDevKit.Address.from_string).toHaveBeenCalledWith(
        'bc1qrecipient',
        'bitcoin',
      );
      expect(BitcoinDevKit.Amount.from_sat).toHaveBeenCalledWith(1500n);
      expect(builder.add_recipient).toHaveBeenCalledTimes(1);
      expect(builder.add_recipient).toHaveBeenCalledWith(
        expect.objectContaining({
          script_pubkey: scriptPubkey,
          amount,
        }),
      );
      expect(result).toBe(adapter);
    });

    it('throws a ValidationError with the address and amount when the address is invalid', () => {
      const { adapter } = setupTest();
      vi.spyOn(BitcoinDevKit.Address, 'from_string').mockImplementation(() => {
        throw new Error('Invalid address');
      });

      let caught: unknown;
      try {
        adapter.addRecipient('1500', 'not-an-address');
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ValidationError);
      expect(caught).toMatchObject({
        message: 'Invalid recipient',
        data: { amount: '1500', address: 'not-an-address' },
      });
      expect((caught as ValidationError).cause).toStrictEqual(
        new Error('Invalid address'),
      );
    });

    it('throws a ValidationError when the amount is invalid', () => {
      const { adapter } = setupTest();
      vi.spyOn(BitcoinDevKit.Address, 'from_string').mockReturnValue(
        mock<Address>({ script_pubkey: mock<ScriptBuf>() }),
      );
      vi.spyOn(BitcoinDevKit.Amount, 'from_sat').mockImplementation(() => {
        throw new Error('Invalid amount');
      });

      expect(() => adapter.addRecipient('-1', 'bc1qrecipient')).toThrow(
        ValidationError,
      );
    });
  });

  describe('addRecipientByScript', () => {
    it('adds the recipient script and amount to the builder', () => {
      const { adapter, builder } = setupTest();
      const scriptPubkey = mock<ScriptBuf>();
      const amount = mock<Amount>({ to_sat: () => 42n });

      const result = adapter.addRecipientByScript(amount, scriptPubkey);

      expect(builder.add_recipient).toHaveBeenCalledWith(
        expect.objectContaining({ script_pubkey: scriptPubkey, amount }),
      );
      expect(result).toBe(adapter);
    });
  });

  describe('feeRate', () => {
    it.each([
      [2.9, 2n],
      [0.5, 1n],
      [0, 0n],
    ])('sets the BDK fee rate for %s sat/vB', (feeRate, expected) => {
      const { adapter, builder } = setupTest();
      const bdkFeeRate = mock<FeeRate>();
      const feeRateSpy = vi
        .spyOn(BitcoinDevKit, 'FeeRate')
        .mockImplementation(function () {
          return bdkFeeRate;
        });

      const result = adapter.feeRate(feeRate);

      expect(feeRateSpy).toHaveBeenCalledWith(expected);
      expect(builder.fee_rate).toHaveBeenCalledWith(bdkFeeRate);
      expect(result).toBe(adapter);
    });
  });

  describe('drainWallet', () => {
    it('drains the wallet', () => {
      const { adapter, builder } = setupTest();

      expect(adapter.drainWallet()).toBe(adapter);
      expect(builder.drain_wallet).toHaveBeenCalledTimes(1);
    });
  });

  describe('drainTo', () => {
    it('parses the address and drains to its script', () => {
      const { adapter, builder } = setupTest();
      const scriptPubkey = mock<ScriptBuf>();
      vi.spyOn(BitcoinDevKit.Address, 'from_string').mockReturnValue(
        mock<Address>({ script_pubkey: scriptPubkey }),
      );

      expect(adapter.drainTo('bc1qdrain')).toBe(adapter);
      expect(BitcoinDevKit.Address.from_string).toHaveBeenCalledWith(
        'bc1qdrain',
        'bitcoin',
      );
      expect(builder.drain_to).toHaveBeenCalledWith(scriptPubkey);
    });
  });

  describe('drainToByScript', () => {
    it('drains to the given script', () => {
      const { adapter, builder } = setupTest();
      const scriptPubkey = mock<ScriptBuf>();

      expect(adapter.drainToByScript(scriptPubkey)).toBe(adapter);
      expect(builder.drain_to).toHaveBeenCalledWith(scriptPubkey);
    });
  });

  describe('unspendable', () => {
    it('does not call BDK when the list is empty', () => {
      const { adapter, builder } = setupTest();

      expect(adapter.unspendable([])).toBe(adapter);
      expect(builder.unspendable).not.toHaveBeenCalled();
    });

    it('parses and forwards the unspendable outpoints', () => {
      const { adapter, builder } = setupTest();
      const outpoints = [mock<OutPoint>(), mock<OutPoint>()] as const;
      const fromStringSpy = vi
        .spyOn(BitcoinDevKit.OutPoint, 'from_string')
        .mockReturnValueOnce(outpoints[0])
        .mockReturnValueOnce(outpoints[1]);

      expect(adapter.unspendable(['txid-1:0', 'txid-2:1'])).toBe(adapter);
      expect(fromStringSpy).toHaveBeenNthCalledWith(1, 'txid-1:0');
      expect(fromStringSpy).toHaveBeenNthCalledWith(2, 'txid-2:1');
      expect(builder.unspendable).toHaveBeenCalledWith(outpoints);
    });
  });

  describe('untouchedOrdering', () => {
    it('uses the untouched ordering', () => {
      const { adapter, builder } = setupTest();

      expect(adapter.untouchedOrdering()).toBe(adapter);
      expect(builder.ordering).toHaveBeenCalledWith(TxOrdering.Untouched);
    });
  });

  describe('finish', () => {
    it('returns the finished PSBT', () => {
      const { adapter, builder } = setupTest();
      const psbt = mock<Psbt>();
      builder.finish.mockReturnValue(psbt);

      expect(adapter.finish()).toBe(psbt);
    });
  });
});
