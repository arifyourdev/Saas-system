import type { ApiConfig, WorkerConfig } from '../../platform/config/config.js';

export const IDENTITY_CONFIG = Symbol('IDENTITY_CONFIG');
export type IdentityConfig = ApiConfig;
export type IdentityWorkerConfig = WorkerConfig;
