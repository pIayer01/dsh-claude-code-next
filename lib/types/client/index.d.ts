import type { Context } from './types.js';
/**
 * Services required before the panel can register: the slot registry and
 * connection (0.3 client runtime), plus the client job-roster service
 * (`ctx.jobs`, installed by @deepseek-ai/dsh-api-job-controller/client),
 * which replaced the retired `useSessions().jobsBySession` push.
 */
export declare const inject: string[];
/**
 * Client plugin body.
 * @param ctx - the client cordis context (slots + connection + jobs).
 */
export declare function apply(ctx: Context): void;
