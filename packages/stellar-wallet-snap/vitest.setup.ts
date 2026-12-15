import { config } from 'dotenv';

import { registerMockSnap } from '../../tests/vitest/mock-snap';
import { mockSnapDefaultEnv } from '../../tests/vitest/mock-snap-env';

// Load the environment variables for the Snap
config({ quiet: true });

// Tests cover the classic (non-sponsored) behaviour. Ignore any local dev sponsorship flags.
delete process.env.STELLAR_ENABLE_GAS_SPONSORSHIP;
delete process.env.STELLAR_ENABLE_TRUSTLINES_SPONSORSHIP;

// Globally mock the snap
registerMockSnap();

// Mock the default environment for the Snap
mockSnapDefaultEnv();
