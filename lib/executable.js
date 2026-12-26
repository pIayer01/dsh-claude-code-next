/**
 * Locate the Claude Code executable the plugin should run.
 *
 * Resolution order (first hit wins):
 *
 *   1. an explicit `pathToClaudeCodeExecutable` (plugin config, or the
 *      per-call `claude_code` argument) — `~`, `%VAR%` and `${VAR}` are
 *      expanded, surrounding quotes are stripped;
 *   2. the native binary bundled in an installed VS Code-family extension
 *      (`anthropic.claude-code-<version>/resources/native-binary/claude[.exe]`)
 *      — when several versions are installed the highest version wins;
 *   3. the native binary bundled with `@anthropic-ai/claude-agent-sdk`
 *      (`@anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude[.exe]`);
 *   4. a `claude` binary on PATH.
 *
 * Nothing machine-specific is hardcoded: every candidate is discovered from
 * the home directory or the running installation, and the explicit option
 * always wins. Step 4 only hands the SDK a native executable; a Windows
 * `.cmd`/`.bat` shim cannot be spawned directly by the SDK, so when only a
 * shim exists the SDK keeps its own bundled binary and `pathCommand` records
 * where the shim is (the usage probe can still run it through a shell).
 */
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
/** Directory names (relative to the home directory) holding VS Code-family extensions. */
const EXTENSION_ROOTS = [
    '.vscode/extensions',
    '.vscode-insiders/extensions',
    '.vscode-oss/extensions',
    '.vscodium/extensions',
    '.cursor/extensions',
    '.windsurf/extensions',
    '.vscode-server/extensions',
];
const VSCODE_EXTENSION_PREFIX = 'anthropic.claude-code-';
const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
function defaultIsFile(file) {
    try {
        return statSync(file).isFile();
    }
    catch {
        return false;
    }
}
function defaultReadDir(dir) {
    return readdirSync(dir);
}
function defaultCanExecute(file) {
    try {
        accessSync(file, constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Normalize a user-supplied executable path: trim, drop surrounding quotes,
 * expand `%VAR%` / `${VAR}` from the environment, and expand a leading `~`.
 */
export function expandExecutablePath(raw, env = process.env, home = homedir()) {
    let value = raw.trim();
    if (value.length >= 2) {
        const first = value[0];
        const last = value[value.length - 1];
        if ((first === '"' && last === '"') || (first === "'" && last === "'"))
            value = value.slice(1, -1).trim();
    }
    value = value.replace(/%([^%]+)%/g, (match, name) => {
        const hit = env[name];
        return typeof hit === 'string' && hit !== '' ? hit : match;
    });
    value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
        const hit = env[name];
        return typeof hit === 'string' && hit !== '' ? hit : match;
    });
    if (value === '~')
        return home;
    if (value.startsWith('~/') || value.startsWith('~\\'))
        return join(home, value.slice(2));
    return value;
}
/** Whether `file` is a regular file the OS can actually execute. */
export function isUsableExecutable(file, options = {}) {
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    if (!isFile(file))
        return false;
    if (platform === 'win32')
        return true;
    const canExecute = options.canExecute ?? defaultCanExecute;
    return canExecute(file);
}
function parseVersion(text) {
    const match = /^(\d+(?:\.\d+)*)/.exec(text);
    if (!match)
        return [];
    return match[1].split('.').map((part) => Number.parseInt(part, 10));
}
function compareVersions(a, b) {
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0)
            return diff;
    }
    return 0;
}
/**
 * The native binary bundled with the newest installed VS Code-family Claude
 * Code extension (VS Code, Insiders, VSCodium, Cursor, Windsurf, Remote).
 * Package folders are scanned under the home directory; the directory layout
 * `<home>/<root>/anthropic.claude-code-<version>/resources/native-binary/claude[.exe]`
 * is the extension's own shipping layout, so no version or absolute path is
 * hardcoded.
 */
export function vscodeExtensionExecutable(options = {}) {
    const platform = options.platform ?? process.platform;
    const home = options.home ?? homedir();
    const isFile = options.isFile ?? defaultIsFile;
    const readDir = options.readDir ?? defaultReadDir;
    const binaryName = platform === 'win32' ? 'claude.exe' : 'claude';
    const candidates = [];
    for (const root of EXTENSION_ROOTS) {
        const base = join(home, ...root.split('/'));
        let entries;
        try {
            entries = readDir(base);
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.toLowerCase().startsWith(VSCODE_EXTENSION_PREFIX))
                continue;
            const file = join(base, entry, 'resources', 'native-binary', binaryName);
            if (!isFile(file))
                continue;
            candidates.push({ file, version: parseVersion(entry.slice(VSCODE_EXTENSION_PREFIX.length)), name: entry });
        }
    }
    if (candidates.length === 0)
        return undefined;
    candidates.sort((a, b) => compareVersions(b.version, a.version) || a.name.localeCompare(b.name));
    return candidates[0].file;
}
/**
 * The native binary bundled with the installed `@anthropic-ai/claude-agent-sdk`
 * (its optional platform package). Mirrors the SDK's own lookup, including
 * the Linux musl/glibc preference, so an explicit path and the SDK's fallback
 * always agree.
 */
export function sdkBundledExecutable(options = {}) {
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;
    const isFile = options.isFile ?? defaultIsFile;
    const suffix = platform === 'win32' ? '.exe' : '';
    let preferMusl = false;
    if (platform === 'linux') {
        try {
            const report = typeof process.report?.getReport === 'function'
                ? process.report.getReport()
                : null;
            preferMusl = report != null && report.header?.glibcVersionRuntime === undefined;
        }
        catch {
            preferMusl = false;
        }
    }
    const packages = platform === 'android'
        ? [`${SDK_PACKAGE}-linux-${arch}-android`]
        : platform === 'linux'
            ? (preferMusl
                ? [`${SDK_PACKAGE}-linux-${arch}-musl`, `${SDK_PACKAGE}-linux-${arch}`]
                : [`${SDK_PACKAGE}-linux-${arch}`, `${SDK_PACKAGE}-linux-${arch}-musl`])
            : [`${SDK_PACKAGE}-${platform}-${arch}`];
    let req;
    try {
        req = createRequire(import.meta.url);
    }
    catch {
        return undefined;
    }
    for (const pkg of packages) {
        try {
            const file = req.resolve(`${pkg}/claude${suffix}`);
            if (isFile(file))
                return file;
        }
        catch {
            // platform package not installed; try the next candidate
        }
    }
    return undefined;
}
/**
 * A `claude` command on PATH. Native executables (`.exe`/`.com` on Windows, an
 * executable file on POSIX) are preferred; a Windows `.cmd`/`.bat`/`.ps1` shim
 * is returned with `native: false` because Node cannot spawn it directly.
 */
export function claudeOnPath(options = {}) {
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const isFile = options.isFile ?? defaultIsFile;
    const canExecute = options.canExecute ?? defaultCanExecute;
    const pathValue = env.PATH ?? env.Path ?? env.path ?? '';
    if (pathValue === '')
        return undefined;
    const dirs = pathValue
        .split(delimiter)
        .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
        .filter((dir) => dir !== '');
    if (platform === 'win32') {
        const pathext = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
            .split(';')
            .map((ext) => ext.trim().toLowerCase())
            .filter((ext) => ext !== '');
        let shim;
        for (const dir of dirs) {
            for (const ext of pathext) {
                const file = join(dir, `claude${ext}`);
                if (!isFile(file))
                    continue;
                if (ext === '.exe' || ext === '.com')
                    return { path: file, native: true };
                shim ??= file;
            }
            if (shim === undefined) {
                const bare = join(dir, 'claude');
                if (isFile(bare))
                    shim = bare;
            }
        }
        return shim === undefined ? undefined : { path: shim, native: false };
    }
    for (const dir of dirs) {
        const file = join(dir, 'claude');
        if (isFile(file) && canExecute(file))
            return { path: file, native: true };
    }
    return undefined;
}
/**
 * Resolve the executable according to the documented order: explicit option,
 * VS Code extension binary, SDK bundled binary, PATH, or `none`.
 */
export function resolveClaudeExecutable(configured, options = {}) {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    if (typeof configured === 'string' && configured.trim() !== '') {
        const expanded = expandExecutablePath(configured, env, home);
        return { path: expanded, source: 'config', detail: `pathToClaudeCodeExecutable=${expanded}` };
    }
    const vscode = vscodeExtensionExecutable(options);
    if (vscode !== undefined) {
        return { path: vscode, source: 'vscode-extension', detail: `VS Code extension binary: ${vscode}` };
    }
    const sdk = options.sdkBundled !== undefined ? options.sdkBundled() : sdkBundledExecutable(options);
    if (sdk !== undefined) {
        return { path: sdk, source: 'sdk-bundled', detail: `Claude Agent SDK bundled binary: ${sdk}` };
    }
    const onPath = claudeOnPath(options);
    if (onPath !== undefined) {
        if (onPath.native) {
            return { path: onPath.path, source: 'path', detail: `claude on PATH: ${onPath.path}` };
        }
        return {
            source: 'path',
            pathCommand: onPath.path,
            detail: `found ${onPath.path} on PATH, but a Windows script shim cannot be spawned directly by the SDK; the SDK's bundled binary is used instead`,
        };
    }
    return { source: 'none' };
}
