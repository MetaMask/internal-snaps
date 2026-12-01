export const insufficientBalanceResponse = {
  simulation: {
    status: 'Error',
    error:
      'Reverted: Payment reverted: Account rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh has insufficient balance for asset USD. Current balance: 2.469489, diff: 20',
    error_details: null,
  },
  validation: {
    status: 'Error',
    error: 'Simulation failed',
  },
};

export const noTrustlineResponse = {
  simulation: {
    status: 'Error',
    error:
      'Reverted: Payment reverted: Account rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh has no trustline for USD.rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY',
    error_details: null,
  },
  validation: {
    status: 'Error',
    error: 'Simulation failed',
  },
};

export const successSwapXrpToUsdcResponse = {
  simulation: {
    status: 'Success',
    assets_diffs: {
      rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh: [
        {
          asset: {
            type: 'NATIVE',
            code: 'XRP',
          },
          in: null,
          out: {
            usd_price: 0.36,
            summary: 'Sent 2 XRP',
            value: 2,
            raw_value: 2000000,
          },
          asset_type: 'NATIVE',
        },
        {
          asset: {
            type: 'ASSET',
            code: 'USDC',
            issuer: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY',
            org_name: '',
            org_url: '',
          },
          in: {
            usd_price: 1,
            summary: 'Received 1 USDC',
            value: 1,
            raw_value: 1,
          },
          out: null,
          asset_type: 'ASSET',
        },
      ],
      rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY: [
        {
          asset: {
            type: 'NATIVE',
            code: 'XRP',
          },
          in: {
            usd_price: 0.18,
            summary: 'Received 1 XRP',
            value: 1,
            raw_value: 1000000,
          },
          out: null,
          asset_type: 'NATIVE',
        },
      ],
    },
    exposures: {},
    assets_ownership_diff: {},
    address_details: [],
    account_summary: {
      account_assets_diffs: [],
      account_exposures: [],
      account_ownerships_diff: [],
      total_usd_diff: {
        in: 0,
        out: 0,
        total: 0,
      },
      total_usd_exposure: {},
    },
    transaction_actions: null,
  },
  validation: {
    status: 'Success',
    result_type: 'Benign',
    description: '',
    reason: '',
    classification: '',
    features: [],
  },
};

export const successPaymentXrpResponse = {
  simulation: {
    status: 'Success',
    assets_diffs: {
      rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh: [
        {
          asset: {
            type: 'NATIVE',
            code: 'XRP',
          },
          in: null,
          out: {
            usd_price: 0.18,
            summary: 'Sent 1 XRP',
            value: 1,
            raw_value: 1000000,
          },
          asset_type: 'NATIVE',
        },
      ],
      rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe: [
        {
          asset: {
            type: 'NATIVE',
            code: 'XRP',
          },
          in: {
            usd_price: 0.18,
            summary: 'Received 1 XRP',
            value: 1,
            raw_value: 1000000,
          },
          out: null,
          asset_type: 'NATIVE',
        },
      ],
    },
    exposures: {},
    assets_ownership_diff: {},
    address_details: [],
    account_summary: {
      account_assets_diffs: [],
      account_exposures: [],
      account_ownerships_diff: [],
      total_usd_diff: {
        in: 0,
        out: 0,
        total: 0,
      },
      total_usd_exposure: {},
    },
    transaction_actions: null,
  },
  validation: {
    status: 'Success',
    result_type: 'Benign',
    description: '',
    reason: '',
    classification: '',
    features: [],
  },
};

export const successPaymentUsdcResponse = {
  simulation: {
    status: 'Success',
    assets_diffs: {
      rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh: [
        {
          asset: {
            type: 'ASSET',
            code: 'USDC',
            issuer: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY',
            org_name: '',
            org_url: '',
          },
          in: null,
          out: {
            usd_price: 0,
            summary: 'Sent 0.000001 USDC',
            value: 0.000001,
            raw_value: 0.000001,
          },
          asset_type: 'ASSET',
        },
      ],
      rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe: [
        {
          asset: {
            type: 'ASSET',
            code: 'USDC',
            issuer: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY',
            org_name: '',
            org_url: '',
          },
          in: {
            usd_price: 0,
            summary: 'Received 0.000001 USDC',
            value: 0.000001,
            raw_value: 0.000001,
          },
          out: null,
          asset_type: 'ASSET',
        },
      ],
    },
    exposures: {},
    assets_ownership_diff: {},
    address_details: [],
    account_summary: {
      account_assets_diffs: [],
      account_exposures: [],
      account_ownerships_diff: [],
      total_usd_diff: {
        in: 0,
        out: 0,
        total: 0,
      },
      total_usd_exposure: {},
    },
    transaction_actions: null,
  },
  validation: {
    status: 'Success',
    result_type: 'Benign',
    description: '',
    reason: '',
    classification: '',
    features: [],
  },
};

export const successPaymentMptResponse = {
  simulation: {
    status: 'Success',
    assets_diffs: {
      rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh: [
        {
          asset: {
            type: 'MPT',
            address: '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3',
            name: 'Solv BTC',
            symbol: 'SolvBTC',
            decimals: 8,
          },
          in: null,
          out: {
            usd_price: 0,
            summary: 'Sent 1E-8 SolvBTC',
            value: 0,
            raw_value: 1,
          },
          asset_type: 'MPT',
        },
      ],
      rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe: [
        {
          asset: {
            type: 'MPT',
            address: '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3',
            name: 'Solv BTC',
            symbol: 'SolvBTC',
            decimals: 8,
          },
          in: {
            usd_price: 0,
            summary: 'Received 1E-8 SolvBTC',
            value: 0,
            raw_value: 1,
          },
          out: null,
          asset_type: 'MPT',
        },
      ],
    },
    exposures: {},
    assets_ownership_diff: {},
    address_details: [],
    account_summary: {
      account_assets_diffs: [],
      account_exposures: [],
      account_ownerships_diff: [],
      total_usd_diff: {
        in: 0,
        out: 0,
        total: 0,
      },
      total_usd_exposure: {},
    },
    transaction_actions: null,
  },
  validation: {
    status: 'Success',
    result_type: 'Benign',
    description: '',
    reason: '',
    classification: '',
    features: [],
  },
};

export const invalidRequestResponse = {
  statusCode: 400,
  message: 'account_address must be a valid XRPL classic address.',
};
