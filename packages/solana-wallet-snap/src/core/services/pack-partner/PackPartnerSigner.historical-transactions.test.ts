import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import { getBase64Encoder, getTransactionDecoder } from '@solana/kit';

import { Network } from '../../constants/solana';
import { fromTransactionToBase64String } from '../../sdk-extensions/codecs';
import type { SolanaConnection } from '../connection';
import { PackPartnerSigner } from './PackPartnerSigner';

/** Public historical transactions, fetched read-only through Solana RPC. */
const examples = [
  {
    name: 'buy — mainnet, sponsored fees',
    expectedStandard: undefined,
    scope: Network.Mainnet,
    wire: 'Ao/pwyfkVcjtKcM9gQnqBjcmEg3apwdz0AgbpZetzxbrzzmBoPWWAODHtioYkUqMTm2BHPfjDbhV/6pZcDpZRwHl0/fY5Um0/eee0jTanOkflnAKYwZyd6VGDT+RB8AwFGlnrLjRznFbYOo9qWzUQrn9d/bOaWu6ADHFbfmqObYAAgEECOd71hNwnx/P2MtkMWPpufVol1UMbaqjUg49GQh2vvz+WyBHFpjPc1ZkhlvOkuJEcTLGq5ucF80zsPlAhhcwchOFtAmSSHHIVGp/55P62LZYJDvRyqScl0Cxd670MJ8ga7RlmLExWVGoedg0hIcp1OXnzRLoyQAas9eXDuhNa6QPAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAADG+nrzvtutOj1l82qryXQxsbvkwtL24OR8pgIDRS9dYQVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNBt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKkQMSg+50JJQoZ0tGBeTVLbWsFoyg2HLDnCRtIqLc0cVAQEAAUCgDgBAAYALGNjLTc1ODI1NDhjLWNmOGMtNDJjYi1iMThmLTFhOGQ3Njc0OWM4YTpvcGVuBwUCBQMBAQoMQHh9AQAAAAAGBAAJAxAnAAAAAAAA',
    user: '78ieXfmDY4ZG2t6PzY183YjpmpJkmzThgZHV6ZVxyare',
    amount: '25000000',
    nft: undefined,
  },
  {
    name: 'buy — mainnet, user-paid fees',
    expectedStandard: undefined,
    scope: Network.Mainnet,
    wire: 'AirY9ADUPLF1uY35OD5o+MewRkRbT9kcjfrzxyvEOsl+ifpvHzWE2yhMV/Ve8ZQ67ppoMyxc6spOIXVyn26UJQQ/F8p8JfsRAkJDwiEc3S8TFBQ9TDkORVsuREcmNyfHrcHeNj/kT03RlLujkFsC1MnRDAg2CuO5XNi8LiUaB5YIAgEECGJNNHW20O2pV1BOsKzdN1ewpY1n09GXow5Mo2HRzYRZ53vWE3CfH8/Yy2QxY+m59WiXVQxtqqNSDj0ZCHa+/P59POcox/X7/mcvmiR+j2xVwby+weHGSFx+r8ZAKM56mLRlmLExWVGoedg0hIcp1OXnzRLoyQAas9eXDuhNa6QPAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAADG+nrzvtutOj1l82qryXQxsbvkwtL24OR8pgIDRS9dYQVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNBt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKlYKUzILvBiZaWB1VmM1DpZ1mxmyvop6q0XxjYIN/YTAwQEAAUCgDgBAAYBATFqdXBpdGVyLTEwODBjNTIzLWRjZjMtNGQxZC1iYTg5LTQ0ODUxNjE3MGQxYjpvcGVuBwUCBQMAAAoMQHh9AQAAAAAGBAAJAxAnAAAAAAAA',
    user: '7cjEct8b9jCAyQaCTefikqXkh9iU3j8BaUVdX7pWf3Lc',
    amount: '25000000',
    nft: undefined,
  },
  {
    // https://explorer.solana.com/tx/3ptoxm9XDRA5fxSB8ZsyMMtxn3QB2gH83WMfSx3FFWCXc5KH8Ez5yjqkYQrabxbjZPGg3WH8tVR49bhQMF8ohaZV
    name: 'buyback core — mainnet, fixture 1',
    expectedStandard: 'core',
    scope: Network.Mainnet,
    wire: 'Ao1V2IXY4fpPfIomQ2msIx6lNMeWEYWwB3VGfpIy8gj98LxIKva+ZKeb/IkFPiT33wLn1vma8SU6gw78BU/sCAAAS/q7YXSNNlO3/n/T7PWWmDSwf/9ruJJn/MO7zL6t6tiB2WqKDPOBik4z44r7IFqHIiOa5XjO/u8PYv+/gesKAgEJDud71hNwnx/P2MtkMWPpufVol1UMbaqjUg49GQh2vvz+Yk00dbbQ7alXUE6wrN03V7CljWfT0ZejDkyjYdHNhFl9POcox/X7/mcvmiR+j2xVwby+weHGSFx+r8ZAKM56mLRlmLExWVGoedg0hIcp1OXnzRLoyQAas9eXDuhNa6QPwy3OGLAejXmm1jr4Eax04M3cXWEny1SB7jST4bUjyzsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIyXJY9OJInxuz0QKRSODYMLWhOZ2v8QhASOe9jb6fhZpnp1Fpjwvz4eGn76FE9GJ9ohsIsCtacq5krP94RMHvUDBkZv5SEXMv/srbpyw5vnvIzlu8X3EmssQ5s6QAAAAK9UqxC9l6VCoJ73s5iJ3QzTlKTM6d+mzcl+vi0jW6dIxvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWEFExowiZzlvpFS261pQXu3btWno/ikncgIScUmXjXgBAVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNBt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKmtYi+9xoJU5dK/RNTQ/+YM7mbASJGDR17StZT16H3XpgYIAAUCkNADAAkHBAcAAQsJCQIOAAgACQMQJwAAAAAAAAYGAAIBCgUNAQENBAMKAgAKDBCcqAAAAAAABgwANGp1cGl0ZXItMTA4MGM1MjMtZGNmMy00ZDFkLWJhODktNDQ4NTE2MTcwZDFiOmJ1eWJhY2s=',
    user: '7cjEct8b9jCAyQaCTefikqXkh9iU3j8BaUVdX7pWf3Lc',
    amount: '11050000',
    nft: 'E8u1ezgQJrZ7CNFr6mx7LzSCtbwZL62hNngoqWcb1ZeS',
  },
  {
    // https://explorer.solana.com/tx/5c3JDYakj1EEwM1hMGcSYQWWSNNVHGcH7vDL5tHzxQz4ngDZydhuFhnyp8QQjxGX3kQdTbzrvKhCHVoYko6Ww88V
    name: 'buyback core — mainnet, fixture 2',
    expectedStandard: 'core',
    scope: Network.Mainnet,
    wire: 'AuZI6aKpJIgcKavhzCZU86fpWZVRIw3sSIdQ/M4F0wwrX+RemJ1hxrKJE49t4AFSqIuXSUS1uJsLQqle3eiy1w4PP/s+Ew6iZDav//qRzJ4H22mF2H1NleQaZYJRR76Pqfh/QL6mSFBLoX7em8N5QCNHQbzpRFFzhxcEKiaZfzMEAgEJDud71hNwnx/P2MtkMWPpufVol1UMbaqjUg49GQh2vvz+GJFckPA+y9Zk5lYi4X4ZV+gmsPdbYuD8zHFARjW2nesYi4DycDjvZ8pbu8w4VPL1LrcSiNjjCKkvD9HxjhO0thsFQoLtzbcuh+0YGobImMaaeC5r2fhbU+1VEYkgD3dBtGWYsTFZUah52DSEhynU5efNEujJABqz15cO6E1rpA8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIyXJY9OJInxuz0QKRSODYMLWhOZ2v8QhASOe9jb6fhZpnp1Fpjwvz4eGn76FE9GJ9ohsIsCtacq5krP94RMHvUDBkZv5SEXMv/srbpyw5vnvIzlu8X3EmssQ5s6QAAAAK9UqxC9l6VCoJ73s5iJ3QzTlKTM6d+mzcl+vi0jW6dIxvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWEFSlNamSkhBk0k6HFg2jh8fDW13bySu4HkH6hAQQVEjQv8U+R5FIEONWiY3Ji7Ss2BYifdpsqQNp1jAdim/bTcBt324ddloZPZy+FGzut5rBy0he1fWzeROoz1hX7/AKmUZVQrFDE+F8zFxZJFYnkZ9lH8kSOmOB05ShGfm93xEwYIAAUCkNADAAkHAgcAAQwJCQIOAAgACQMQJwAAAAAAAAYGAAMBCgUNAQENBAQKAwAKDIDspwkAAAAABgsAMnNsYWJ6LWNjNzkxMTcyLWJjNTgtNDk0OS1hZTg1LTRiMGQ1ZTNhMjVlNjpidXliYWNr',
    user: '2euLumARMfXPW4REBXoYrLdLoWqTmXaHUNXD4ZJiPpAe',
    amount: '162000000',
    nft: '2epARjc84XVnkTcWgaXSxF4w6ZDT7Usj5aRnsmaQmRG1',
  },
  {
    // https://explorer.solana.com/tx/GWqYLJgJxmhK9jb1zKm9wSKp4sSLv25UK5u1QxxVfy33CmFjSfzmoeWzvXdf66igfMMAjNzWkno5bUdhTewk1wG?cluster=devnet
    name: 'buyback cnft-core — devnet',
    expectedStandard: 'cnft-core',
    scope: Network.Devnet,
    wire: 'Ag1hCb54cc5KBhXIVkTQGGDhds1l0FFbG75xpuik7ENJG3Y8xz1Ig1DvgebMUzxdXJBL4qLmhJzqB/x75iE8AwOwEDrxIBzDvN4sSA6nmGt/pXaTdo3fRh5mrT0BEtGBaopqMzvWNrELlnhHdVW5zW2EWwB0q3ukv0tFxTyLbSgFAgERF4akCFBHeIP62Wfd1yRpn2NSJu3WGlYaXwdBjxcDWn9/TSP3UbPRAsNkSm0xxBxWJDUEVJVCXuhHVo/TezuUPIh+mQJLp7gDUKag+VNcJaz8jSRtciuCZXeeOUAkW50sXn8tHLsqlhPPfHMQftnlm7Jct1DLzZ9vIrwXjN+kV1iapl/Q0iVbKV89vOYT5NNNwe5f6h3CnjLY2+jkPEYFSjYEu76vWtYfgXOhH6j4FGtaeHCYAfhT3nTJVwkxxYolGwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPzTX8WDnhJHLUtI/zxY+zK1TjbVJRTR+SRUh70H+i+GMlyWPTiSJ8bs9ECkUjg2DC1oTmdr/EIQEjnvY2+n4WZiLgOt5NShpsiR0X1ndv4omWMoT3GiBISY1HK4HwaWlnJIqBOFObrrUvVHBeRKO2m90gFqNveqMOrybSuuru36menUWmPC/Ph4afvoUT0Yn2iGwiwK1pyrmSs/3hEwe9QMGRm/lIRcy/+ytunLDm+e8jOW7xfcSayxDmzpAAAAAwDWBf6rQXj9ljOaGgMfRFWM3qYQMV80Lc88KeymrQJDpKDlVCWX/1NZKyq9G1F33MY5bT1fJDEh9YGJdgpuDe/oIxgmpKE1IjG/qKKJDf+PiKvN9zTY78pIjlzISSOdF9Xiz0njdbV8hGUxtNfTR7RdhfHj/pc5g1f+D1IrCxH0LbgFTI0klxAfxgVZ2/NMs9aSPbosWmTdWJLvNXhRyywVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNBU6uw4U8BYHTgvG+aqBjsao9ODDiFRwWrhwCF1T7gL4LeVmKD68osPvSJWMjM0FL0DqrJA9wMtHeR1egrF3GBgbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpDijV1YG69HjJBvMeCfbvcpeevreERPsKkebalQ9G7rPrYIWEJ2ccwA38xD5WIlGreyVqYj6hSJ03ab3/EJeI9QYMAAUCkNADAAkRBQABAQETBAsUEQYPChANFgeXAXcoBuvq3fgxWN0WNnbz3nFihy5AvT3UTOF6pGblNs6dMWB1Bn/g6M2kxkY9rq2rMMpwxgBwzTFNSsxpUy08d9A81tN5HJFhZsXSRgGG9yM8kn59stzHA8DlALZTyoInO3v62ARdhaRwAcXSRgGG9yM8kn59stzHA8DlALZTyoInO3v62ARdhaRwAQDdAAAAAAAAAN0AAAAMAAkDIE4AAAAAAAAIBgACAQ4GFQEBFQQDDgIACgygf4gCAAAAAAYSAC9jYy1mZmUzMzM2OS0zMzk4LTRkZDYtYTM0NS00MTc4NzM3Zjg0MDM6YnV5YmFjaw==',
    user: '6C8CgF1aGHRconBnqrXp4QrinccvK71Ehk5scbiyJnLX',
    amount: '42500000',
    nft: '7bGr6GxLVhoNGiRaGp1zVxwf1SfR8VWXqHeRSYkv1ka9',
  },
] as const;

function signHistoricalTransaction(
  signer: PackPartnerSigner,
  account: ExtendedKeyringAccount,
  unsignedUserWire: string,
  example: (typeof examples)[number],
): ReturnType<PackPartnerSigner['signBuy']> {
  return example.nft
    ? signer.signBuyback(
        account,
        unsignedUserWire,
        {
          amount: example.amount,
          assetAddress: example.nft,
          expectedStandard: example.expectedStandard,
        },
        example.scope,
      )
    : signer.signBuy(
        account,
        unsignedUserWire,
        { amount: example.amount },
        example.scope,
      );
}

describe('Pack Partner historical transactions', () => {
  it.each(examples)(
    'accepts the authentic presignature and instruction schema for $name',
    async (example) => {
      const { wire, user, scope } = example;
      const getMultipleAccounts = vi.fn(() => {
        throw new Error('REACHED_SNAPSHOT');
      });
      const connection = {
        getRpc: () => ({ getMultipleAccounts }),
      } as unknown as SolanaConnection;
      const account = {
        address: user,
        scopes: [scope],
      } as unknown as ExtendedKeyringAccount;
      const signer = new PackPartnerSigner(connection);
      const historical = getTransactionDecoder().decode(
        getBase64Encoder().encode(wire),
      );
      const unsignedUserWire = fromTransactionToBase64String({
        ...historical,
        signatures: { ...historical.signatures, [user]: undefined },
      });
      const signing = signHistoricalTransaction(
        signer,
        account,
        unsignedUserWire,
        example,
      );
      await expect(signing).rejects.toThrow('REACHED_SNAPSHOT');
      expect(getMultipleAccounts).toHaveBeenCalledTimes(1);
    },
  );
});
