/**
 * Structural mirrors of the DSH client runtime pieces this bundle touches.
 *
 * A third-party plugin resolves outside the harness monorepo, so upstream's
 * `declare module` augmentations never reach this Context. Everything below
 * restates only the exact runtime shapes used here; drift stays contained to
 * this file. No Node types may appear here — this graph is browser-only.
 */
/** Lifecycle status of one background job (closed wire union). */
export type JobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed';
/** One background job as the harness's client job roster (0.3 `ctx.jobs`) reports it. */
export interface JobView {
    id: string;
    kind: string;
    label: string;
    status: JobStatus;
    detail?: string;
    startedAt: number;
    finishedAt?: number;
}
/**
 * The client job-roster service (0.3 `ctx.jobs`, installed by
 * `@deepseek-ai/dsh-api-job-controller/client`). `watchRows` keeps one
 * reference-counted roster stream open for a session; `state` is the
 * observable snapshot the roster frames write into. The panel only reads the
 * roster and watches it — output and cancellation stay on this plugin's own
 * `claudeCode/*` remotes, which serve the structured event stream and cancel
 * through the plugin's AbortController.
 */
export interface JobsClient {
    readonly state: {
        getSnapshot(): {
            rows: Readonly<Record<string, readonly JobView[]>>;
        };
        subscribe(listener: () => void): () => void;
    };
    watchRows(sessionId: string): () => void;
}
/** Props the runtime hands a `conversation.view` entry (session scope; others are extra standard props). */
export interface ViewProps {
    sessionId: string;
}
/** RPC result envelope produced by the api-gateway. */
export type RpcResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: {
        code?: string;
        message?: string;
    };
};
/** The connection service face: only the generic unary RPC caller is used. */
export interface ConnectionService {
    rpc: {
        call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>;
    };
}
/** Registration options accepted by `ctx.slots.register` (subset). */
export interface SlotRegisterOptions {
    name: string;
    id?: string;
    /** Dispatch key of a keyed slot (e.g. the bundle package name for `plugins.bundle.config`). */
    key?: string;
    order?: number;
    label?: string | (() => string);
    /** Props factory injected into the registered component (subset of DSH's slot `inject`). */
    inject?: () => Record<string, unknown>;
}
/** The client slots registry face. */
export interface SlotsService {
    register(options: SlotRegisterOptions, component: unknown): () => void;
    /** Runs the callback for each declaration lifetime of a slot. */
    inject(key: string, callback: () => () => void): () => void;
}
/** One path-addressed edit to a Host plugin entry's settings namespace (DSH 0.3 settings mutation op). */
export type SettingsPathOp = {
    op: 'set';
    path: readonly string[];
    value: unknown;
} | {
    op: 'unset';
    path: readonly string[];
};
/** Accepted values and write state of one Host plugin entry's configuration form. */
export interface ConfigFormSnapshot<T> {
    /** `loading` until the first accepted section, `ready` while one stands, `unavailable` when the Host does not serve it. */
    status: 'loading' | 'ready' | 'unavailable';
    /** Effective config values projected onto the entry's volatile fields. */
    value?: T;
    /** Composition layer beneath the user override. */
    base?: unknown;
    /** Raw user layer as stored; field presence marks an override. */
    user?: unknown;
    /** Namespace revision fencing the next write. */
    revision?: number;
    /** Whether the Host document accepts writes. */
    writable: boolean;
}
/**
 * Shared configuration form for one Host plugin entry (subset of DSH's
 * `ConfigForm` from `@deepseek-ai/dsh-client-ui-settings`). Writes go through
 * the Host settings document and update the running plugin live when its
 * config field is declared volatile.
 */
export interface ConfigFormClient<T> {
    getSnapshot(): ConfigFormSnapshot<T>;
    subscribe(listener: () => void): () => void;
    set(field: string, value: unknown): Promise<boolean>;
    unset(field: string): Promise<boolean>;
    mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<boolean>;
}
/** Client `configForms` service (provided by `@deepseek-ai/dsh-client-ui-settings`). */
export interface ConfigFormsService {
    /** Shared form for the Host plugin entry with this id. */
    get<T>(entryId: string): ConfigFormClient<T>;
}
/** The client cordis context this bundle needs. */
export interface Context {
    slots: SlotsService;
    connection: ConnectionService;
    /** Client background-job roster service (0.3 `ctx.jobs`). */
    jobs: JobsClient;
    /** Shared Host plugin configuration forms; present only when the settings UI is loaded. */
    configForms?: ConfigFormsService;
    /**
     * Cordis optional-service injection: runs `callback` with a child scope once
     * every named service exists; the scope is disposed when one goes away.
     */
    inject(deps: readonly string[], callback: (scope: Context) => void): unknown;
}
/** One delegation as `claudeCode/listJobs` returns it. */
export interface JobInfo {
    jobId: string;
    label: string;
    task: string;
    /** Claude model alias/id of the run; `null` when the host recorded none. */
    model?: string | null;
    status: 'running' | 'completed' | 'failed' | 'killed';
    startedAt: number;
    finishedAt?: number;
    claudeSessionId?: string;
    costUsd?: number;
    numTurns?: number;
    durationMs?: number;
    finalOutput?: string;
    failureDetail?: string;
}
/** One incremental output read from `claudeCode/readOutput`. */
export interface ReadOutputResult {
    text: string;
    nextOffset: number;
    truncated: boolean;
    status: 'running' | 'completed' | 'failed' | 'killed';
}
/**
 * One structured item of a delegation's message stream (host `ClaudeEvent`).
 *
 * The wire is untyped on purpose — the panel re-validates every event in
 * `api.readEvents` rather than trusting the gateway payload.
 */
export type ClaudeEvent = {
    type: 'text';
    text: string;
} | {
    type: 'thinking';
    thinking: string;
    signature?: string;
} | {
    type: 'tool_use';
    id?: string;
    name: string;
    input: unknown;
} | {
    type: 'tool_result';
    tool_use_id: string | null;
    content: string;
    isError?: boolean;
} | {
    type: 'result';
    text: string;
    costUsd?: number;
    numTurns?: number;
    durationMs?: number;
    isError?: boolean;
} | {
    type: 'warning';
    text: string;
};
/** One incremental event read from `claudeCode/readEvents`. */
export interface ReadEventsResult {
    events: ClaudeEvent[];
    nextOffset: number;
    truncated: boolean;
    status: 'running' | 'completed' | 'failed' | 'killed';
}
/** Go/no-go signal the host derives from the windows and the limit severities. */
export type UsageAdvice = 'normal' | 'caution' | 'blocked' | 'unknown';
/** One rolling quota window (5h / 7d) as the usage bar renders it. */
export interface UsageWindowView {
    utilizationPercent: number | null;
    resetsAt: string | null;
}
/** One `limits[]` row; a non-null `scopeModel` makes it a per-model limit. */
export interface UsageLimitView {
    kind: string;
    group: string | null;
    percent: number | null;
    severity: string | null;
    resetsAt: string | null;
    scopeModel: string | null;
    isActive: boolean;
}
/**
 * The quota snapshot as `claudeCode/usage` returns it (host `UsageSnapshotWire`).
 *
 * Absence is always `null`, never `undefined` — the gateway refuses to encode
 * `undefined`, and `api.getUsage` re-validates every field anyway.
 */
export interface UsageView {
    ok: boolean;
    loggedIn: boolean;
    error: string | null;
    subscription: {
        type: string | null;
        rateLimitTier: string | null;
        billingType: string | null;
    };
    fiveHour: UsageWindowView | null;
    sevenDay: UsageWindowView | null;
    limits: UsageLimitView[];
    advice: UsageAdvice;
    cache: {
        fetchedAt: string | null;
        ageMinutes: number | null;
        maybeStale: boolean;
    };
    warnings: string[];
}
