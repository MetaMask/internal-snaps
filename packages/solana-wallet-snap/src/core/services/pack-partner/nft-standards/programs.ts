import { address } from '@solana/kit';

// Protocol identities, not provider trust policy. Pack Partner addresses live
// in ../constants.ts. Standards import this module, never another validator.
export const CORE_PROGRAM_ADDRESS = address(
  'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d',
);

export const BUBBLEGUM_PROGRAM_ADDRESS = address(
  'BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY',
);

export const COMPRESSION_PROGRAM_ADDRESS = address(
  'mcmt6YrQEMKw8Mw43FmpRLmf7BqRnFMKmAcbxE3xkAW',
);

export const NOOP_PROGRAM_ADDRESS = address(
  'mnoopTCrg4p8ry25e4bcWA9XZjbNjMTfgYVGGEdRsf3',
);
