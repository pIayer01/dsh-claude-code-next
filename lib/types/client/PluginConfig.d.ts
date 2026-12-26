/**
 * Configuration form shown on the DSH Plugins page under the dsh-claude-code
 * bundle: the `pathToClaudeCodeExecutable` input.
 *
 * The form is the Host entry `claude-code`'s shared settings form
 * (`ctx.configForms.get('claude-code')`, injected by `apply`). Its schema
 * field is declared volatile, so a save is committed into the running plugin
 * without a restart and the next `claude_code` call uses the new executable.
 * The field stays optional: leaving it empty clears the override and falls
 * back to auto-detection (VS Code extension binary → SDK bundled binary → PATH).
 */
import { type ReactNode } from 'react';
import type { ConfigFormClient } from './types.js';
/** Host entry id of the plugin row (the settings namespace) and the field edited here. */
export declare const CONFIG_ENTRY_ID = "claude-code";
export declare const EXECUTABLE_FIELD = "pathToClaudeCodeExecutable";
export interface PluginConfigProps {
    /** Shared settings form for the Host entry `claude-code`, injected by `apply`. */
    form: ConfigFormClient<Record<string, unknown>>;
}
export declare function PluginConfig(props: PluginConfigProps): ReactNode;
