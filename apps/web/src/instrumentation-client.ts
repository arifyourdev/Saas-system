import { config } from 'zod';

/**
 * Runs in the browser before everything else, and so before the first schema is made. Zod would try then whether it may
 * turn its checks into code. The policy of our pages never allows that, and each try would count as an attack.
 */
config({ jitless: true });
