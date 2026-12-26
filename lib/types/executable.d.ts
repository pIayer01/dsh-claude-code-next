export type ClaudeExecutableSource = 'config' | 'vscode-extension' | 'sdk-bundled' | 'path' | 'none';
export interface ResolvedClaudeExecutable {
    /**
     * Native executable to pass as the SDK's `pathToClaudeCodeExecutable`.
     * `undefined` lets the SDK pick its own built-in binary (the `'none'` and
     * shim-only `'path'` cases).
     */
    path?: string;
    source: ClaudeExecutableSource;
    /** Human-readable origin, for diagnostics and tests. */
    detail?: string;
    /** A `claude` found on PATH that the SDK cannot spawn directly (a shell shim). */
    pathCommand?: string;
}
/** Options shared by the discovery helpers; tests inject a fake filesystem view. */
export interface ExecutableDiscoveryOptions {
    platform?: NodeJS.Platform;
    arch?: string;
    home?: string;
    env?: NodeJS.ProcessEnv;
    /** Existence check for a regular file. Defaults to `statSync().isFile()`. */
    isFile?: (file: string) => boolean;
    /** Directory listing. Defaults to `readdirSync()`. */
    readDir?: (dir: string) => string[];
    /** POSIX execute-bit check. Defaults to `accessSync(X_OK)`. */
    canExecute?: (file: string) => boolean;
    /** Override the SDK bundled-binary lookup (tests). */
    sdkBundled?: () => string | undefined;
}
/**
 * Normalize a user-supplied executable path: trim, drop surrounding quotes,
 * expand `%VAR%` / `${VAR}` from the environment, and expand a leading `~`.
 */
export declare function expandExecutablePath(raw: string, env?: NodeJS.ProcessEnv, home?: string): string;
/** Whether `file` is a regular file the OS can actually execute. */
export declare function isUsableExecutable(file: string, options?: Pick<ExecutableDiscoveryOptions, 'platform' | 'isFile' | 'canExecute'>): boolean;
/**
 * The native binary bundled with the newest installed VS Code-family Claude
 * Code extension (VS Code, Insiders, VSCodium, Cursor, Windsurf, Remote).
 * Package folders are scanned under the home directory; the directory layout
 * `<home>/<root>/anthropic.claude-code-<version>/resources/native-binary/claude[.exe]`
 * is the extension's own shipping layout, so no version or absolute path is
 * hardcoded.
 */
export declare function vscodeExtensionExecutable(options?: ExecutableDiscoveryOptions): string | undefined;
/**
 * The native binary bundled with the installed `@anthropic-ai/claude-agent-sdk`
 * (its optional platform package). Mirrors the SDK's own lookup, including
 * the Linux musl/glibc preference, so an explicit path and the SDK's fallback
 * always agree.
 */
export declare function sdkBundledExecutable(options?: ExecutableDiscoveryOptions): string | undefined;
/**
 * A `claude` command on PATH. Native executables (`.exe`/`.com` on Windows, an
 * executable file on POSIX) are preferred; a Windows `.cmd`/`.bat`/`.ps1` shim
 * is returned with `native: false` because Node cannot spawn it directly.
 */
export declare function claudeOnPath(options?: ExecutableDiscoveryOptions): {
    path: string;
    native: boolean;
} | undefined;
/**
 * Resolve the executable according to the documented order: explicit option,
 * VS Code extension binary, SDK bundled binary, PATH, or `none`.
 */
export declare function resolveClaudeExecutable(configured?: string, options?: ExecutableDiscoveryOptions): ResolvedClaudeExecutable;
