import type { ClaudeCodeApi } from './api.js';
import type { JobsClient, ViewProps } from './types.js';
/**
 * Build the view component bound to one API surface. The connection and job
 * roster services are only reachable from the plugin context, so the binding
 * happens at registration time instead of through a prop.
 */
export declare function createClaudeCodeView(api: ClaudeCodeApi, jobs: JobsClient): ({ sessionId }: ViewProps) => import("react").JSX.Element;
