import { Context, type Volatile } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { delegateModelFor, delegateEffortFor } from './delegate-model.js';
export { delegateModelFor, delegateEffortFor };
declare module '@deepseek-ai/dsh-jobs' {
    interface JobKindMap {
        'claude-code': 'claude-code';
    }
}
export declare const name = "claude-code";
export declare const inject: string[];
export interface SubagentConfig {
    description: string;
    prompt: string;
    tools?: string[];
    disallowedTools?: string[];
    model?: string;
    maxTurns?: number;
    initialPrompt?: string;
    background?: boolean;
}
export interface Config {
    model: string;
    followMainModel: boolean;
    followMainEffort: boolean;
    permissionMode: string;
    maxTurns: number;
    timeoutMs: number;
    warnTimeoutMs: number;
    warnIntervalMs: number;
    cwd?: string;
    allowedTools?: string[];
    /**
     * Live-editable from the DSH Plugins page: the schema field is `.volatile()`,
     * so the loader hands the plugin a volatile reference updated in place when
     * the settings form saves (no plugin restart). Structural tests pass a plain
     * string; read it through {@link configuredExecutablePath} either way.
     */
    pathToClaudeCodeExecutable: Volatile<string | undefined>;
    effort?: string;
    maxThinkingTokens?: number;
    thinkingMode?: 'adaptive' | 'disabled';
    maxBudgetUsd?: number;
    appendSystemPrompt?: string;
    allowDangerouslySkipPermissions: boolean;
    proxy?: string;
    subagents?: Record<string, SubagentConfig>;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    model: z<string, string, "defined">;
    followMainModel: z<boolean, boolean, "defined">;
    followMainEffort: z<boolean, boolean, "defined">;
    permissionMode: z<string, string, "defined">;
    maxTurns: z<number, number, "defined">;
    timeoutMs: z<number, number, "defined">;
    warnTimeoutMs: z<number, number, "defined">;
    warnIntervalMs: z<number, number, "defined">;
    cwd: z<string, string, "plain">;
    allowedTools: z<string[], string[], "plain">;
    pathToClaudeCodeExecutable: z<string, string, "volatile">;
    effort: z<string, string, "defined">;
    maxThinkingTokens: z<number, number, "plain">;
    thinkingMode: z<"adaptive" | "disabled", "adaptive" | "disabled", "plain">;
    maxBudgetUsd: z<number, number, "plain">;
    appendSystemPrompt: z<string, string, "plain">;
    allowDangerouslySkipPermissions: z<boolean, boolean, "defined">;
    proxy: z<string, string, "plain">;
    subagents: z<import("@deepseek-ai/cosmokit").Dict<{
        description?: string | null | undefined;
        prompt?: string | null | undefined;
        tools?: string[] | null | undefined;
        disallowedTools?: string[] | null | undefined;
        model?: string | null | undefined;
        maxTurns?: number | null | undefined;
        initialPrompt?: string | null | undefined;
        background?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict, string>, import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
        description: z<string, string, "defined">;
        prompt: z<string, string, "defined">;
        tools: z<string[], string[], "plain">;
        disallowedTools: z<string[], string[], "plain">;
        model: z<string, string, "plain">;
        maxTurns: z<number, number, "plain">;
        initialPrompt: z<string, string, "plain">;
        background: z<boolean, boolean, "plain">;
    }>>, string>, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
    model: z<string, string, "defined">;
    followMainModel: z<boolean, boolean, "defined">;
    followMainEffort: z<boolean, boolean, "defined">;
    permissionMode: z<string, string, "defined">;
    maxTurns: z<number, number, "defined">;
    timeoutMs: z<number, number, "defined">;
    warnTimeoutMs: z<number, number, "defined">;
    warnIntervalMs: z<number, number, "defined">;
    cwd: z<string, string, "plain">;
    allowedTools: z<string[], string[], "plain">;
    pathToClaudeCodeExecutable: z<string, string, "volatile">;
    effort: z<string, string, "defined">;
    maxThinkingTokens: z<number, number, "plain">;
    thinkingMode: z<"adaptive" | "disabled", "adaptive" | "disabled", "plain">;
    maxBudgetUsd: z<number, number, "plain">;
    appendSystemPrompt: z<string, string, "plain">;
    allowDangerouslySkipPermissions: z<boolean, boolean, "defined">;
    proxy: z<string, string, "plain">;
    subagents: z<import("@deepseek-ai/cosmokit").Dict<{
        description?: string | null | undefined;
        prompt?: string | null | undefined;
        tools?: string[] | null | undefined;
        disallowedTools?: string[] | null | undefined;
        model?: string | null | undefined;
        maxTurns?: number | null | undefined;
        initialPrompt?: string | null | undefined;
        background?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict, string>, import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
        description: z<string, string, "defined">;
        prompt: z<string, string, "defined">;
        tools: z<string[], string[], "plain">;
        disallowedTools: z<string[], string[], "plain">;
        model: z<string, string, "plain">;
        maxTurns: z<number, number, "plain">;
        initialPrompt: z<string, string, "plain">;
        background: z<boolean, boolean, "plain">;
    }>>, string>, "plain">;
}>>, "plain">;
export declare function apply(ctx: Context, config: Config): void;
