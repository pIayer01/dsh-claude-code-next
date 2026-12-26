/**
 * Offline runtime smoke test for the dsh 0.3 build.
 *
 * Loads the BUILT host plugin (lib/index.js) on a real cordis Context with
 * mocked registries and a scripted @anthropic-ai/claude-agent-sdk `query`, so
 * the 0.3 runtime contracts are exercised without a live LLM or DSH process:
 *
 *   - defineTool schema compilation + registration under 0.3's DSL
 *   - foreground delegation: main model/effort/cwd resolution (0.3 APIs and
 *     the legacy fallbacks) and the SDK options handed to `query`
 *   - background job seam: jobs.start({ owner: SessionId, toolCall, run }),
 *     handle.append, { cancel, done } hooks, JobOutcome.result
 *   - cancellation via the UI remote, hooks.cancel, timeout, failure mapping
 *   - client bundle wrapper, seed-only requires, and apply() registration on
 *     the 0.3 client services (slots + connection + jobs) incl. an SSR paint
 *
 * Run with: node --experimental-test-module-mocks scripts/test-runtime.mjs
 * (mock.module is behind that flag). Rebuild first: npm run build.
 */
import { mock } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { LocalJobRegistry } from '@deepseek-ai/dsh-jobs-local'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create } from 'react-test-renderer'

// ---------------------------------------------------------------------------
// Mock the Claude Agent SDK before importing the built plugin. `query` is a
// thin shell over `currentQuery`, which each test sets to a scripted stream.
// ---------------------------------------------------------------------------
let currentQuery = () => {
  throw new Error('no scripted query in this test')
}
const queryCalls = []

mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    query: (params) => {
      queryCalls.push(params)
      return currentQuery(params)
    },
  },
})

const plugin = await import('../lib/index.js')
const executableMod = await import('../lib/executable.js')

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'dsh-cc-runtime-'))
const workDir = join(root, 'work') // ctx.workingDirectory.get(session)
const headerDir = join(root, 'header') // session.header.cwd (creation-time project)
const overrideDir = join(root, 'override') // config.cwd / explicit arg
for (const dir of [workDir, headerDir, overrideDir]) mkdirSync(dir)
// preflight only checks existence; the mock SDK never spawns it. The name is
// the native one because Windows rejects a .cmd shim as pathToClaudeCodeExecutable.
const fakeClaude = join(root, process.platform === 'win32' ? 'claude.exe' : 'claude')
writeFileSync(fakeClaude, '')
if (process.platform !== 'win32') chmodSync(fakeClaude, 0o755)

/** Run `fn` with HOME/USERPROFILE pointed at a temp home so discovery is hermetic. */
async function withHome(home, fn) {
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
  process.env.USERPROFILE = home
  process.env.HOME = home
  try {
    return await fn()
  } finally {
    for (const key of ['USERPROFILE', 'HOME']) {
      const value = saved[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** Create a fake VS Code-family extension bundled binary under `home`. */
function fakeVscodeExtension(home, { root = '.vscode/extensions', version = '2.1.358', platform = process.platform } = {}) {
  const dir = join(home, ...root.split('/'), `anthropic.claude-code-${version}-${platform === 'win32' ? 'win32-x64' : 'linux-x64'}`)
  const binaryDir = join(dir, 'resources', 'native-binary')
  mkdirSync(binaryDir, { recursive: true })
  const binary = join(binaryDir, platform === 'win32' ? 'claude.exe' : 'claude')
  writeFileSync(binary, '')
  if (platform !== 'win32') chmodSync(binary, 0o755)
  return binary
}

function baseConfig(overrides = {}) {
  return {
    model: 'sonnet',
    followMainModel: true,
    followMainEffort: true,
    permissionMode: 'acceptEdits',
    maxTurns: 100,
    timeoutMs: 7200000,
    warnTimeoutMs: 3600000,
    warnIntervalMs: 1800000,
    effort: 'high',
    allowDangerouslySkipPermissions: false,
    pathToClaudeCodeExecutable: fakeClaude,
    ...overrides,
  }
}

/** Mount the built host plugin on a fresh cordis Context with mocked services. */
function mount({ config = {}, jobs, workingDirectory, projections } = {}) {
  const ctx = new Context()
  const skills = []
  const tools = new Map()
  ctx.provide('skills', { register: (skill) => { skills.push(skill) } })
  ctx.provide('tools', { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } })
  if (jobs !== undefined) ctx.provide('jobs', jobs)
  if (workingDirectory !== undefined) ctx.provide('workingDirectory', workingDirectory)
  if (projections !== undefined) ctx.provide('sessionProjections', projections)
  plugin.apply(ctx, baseConfig(config))
  return {
    ctx,
    skills,
    tools,
    remote: ctx.get('claudeCode'),
    claudeCode: tools.get('claude_code'),
    usageTool: tools.get('claude_code_usage'),
  }
}

/** In-memory stand-in for the 0.3 LocalJobRegistry (same start/run/handle surface). */
function makeFakeJobs() {
  let seq = 0
  const fake = {
    started: [],
    start(spec) {
      const id = `claude-code-job-${++seq}`
      const appends = []
      const handle = {
        id,
        append(text, options) { appends.push({ text, options }) },
        updateProgress() {},
      }
      // LocalJobRegistry runs the producer synchronously inside start().
      const hooks = spec.run(handle)
      fake.started.push({ id, spec, handle, appends, hooks })
      return id
    },
  }
  return fake
}

function makeAgent({ id = 'session-1', current, options, session } = {}) {
  return {
    id,
    ...(current !== undefined ? { model: { current: () => current } } : {}),
    ...(options !== undefined ? { options } : {}),
    session: session ?? { header: { cwd: headerDir } },
  }
}

function makeExec(agent, signal = new AbortController().signal, callId = 'call-1') {
  return { agent, signal, callId, rootCallId: callId }
}

/** Install one scripted async-generator stream as the next SDK `query` result. */
function scripted(streamFactory) {
  currentQuery = (params) => streamFactory(params)
}

/** Full scripted run: partial text deltas, assistant blocks, tool result, success result. */
const successStream = () => (async function* () {
  yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } }
  yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } } }
  yield {
    type: 'assistant',
    session_id: 'claude-session-1',
    message: {
      content: [
        { type: 'text', text: 'Hello' },
        { type: 'thinking', thinking: 'pondering', signature: 'sig-1' },
        { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'a.txt' } },
      ],
    },
  }
  yield {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: [{ type: 'text', text: 'contents of a' }] }] },
  }
  yield {
    type: 'result',
    subtype: 'success',
    result: 'Hello',
    session_id: 'claude-session-1',
    total_cost_usd: 0.12,
    num_turns: 3,
    duration_ms: 4250,
    usage: { input_tokens: 10, output_tokens: 20 },
  }
})()

/** A stream that waits until the SDK abortController fires, then ends cleanly. */
const waitForAbort = (params) => (async function* () {
  const signal = params.options.abortController.signal
  if (!signal.aborted) {
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  }
})()

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

// ---------------------------------------------------------------------------
// Host plugin: registration
// ---------------------------------------------------------------------------
test('register: 0.3 defineTool schemas compile; skills, tools and remote mount', async () => {
  const m = mount()
  assert.deepEqual(m.skills.map((skill) => skill.name), ['claude-code-delegation', 'parallel-dev'])
  assert.ok(m.skills.every((skill) => skill.source === 'runtime'))
  assert.deepEqual([...m.tools.keys()].sort(), ['claude_code', 'claude_code_usage'])
  assert.ok(m.claudeCode.parameters.required.includes('task'))
  assert.ok('pathToClaudeCodeExecutable' in (m.claudeCode.parameters.properties ?? {}))
  // The Plugins-page form edits this entry's volatile fields (dsh-settings
  // projects only volatile schema fields into the settings namespace).
  assert.equal(plugin.Config.dict.pathToClaudeCodeExecutable.meta.volatile, true)
  assert.equal(m.claudeCode.output.schema.type, 'object')
  assert.equal(m.claudeCode.timeoutMs, 7200000)

  // presentCall + render (0.3 tool presentation contract).
  assert.equal(m.claudeCode.presentCall({ task: 'x' }).title, 'Claude Code')
  assert.equal(m.claudeCode.presentCall({ task: 'x', run_in_background: true }).title, 'Claude Code (background)')
  const bgRender = m.claudeCode.output.render({}, { kind: 'background', jobId: 'claude-code-abc' })
  assert.match(bgRender[0].text, /job_output/)
  assert.match(bgRender[0].text, /claude-code-abc/)
  assert.equal(m.usageTool.presentCall({}).title, 'Claude 订阅额度')

  // 0.3 defineTool.execute validates arguments before running the body.
  await assert.rejects(m.claudeCode.execute({}, makeExec(makeAgent())), /task/)

  // Remote surface + blank-session usage answer (no claude shell-out).
  for (const method of ['listJobs', 'readOutput', 'readEvents', 'cancel', 'usage']) {
    assert.equal(typeof m.remote[method], 'function', `remote.${method}`)
  }
  const usage = await m.remote.usage('')
  assert.equal(usage.ok, false)
  assert.equal(usage.error, 'missing sessionId')
  assert.equal(usage.advice, 'unknown')
})

// ---------------------------------------------------------------------------
// Executable discovery (pathToClaudeCodeExecutable)
// ---------------------------------------------------------------------------
test('executable: explicit path wins; ~, %VAR%, ${VAR} and quotes are expanded', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const env = { HOME: home, USERPROFILE: home, MY_BIN: join(home, 'bin') }
  assert.equal(
    executableMod.expandExecutablePath('"~/my tools/claude.exe"', env, home),
    join(home, 'my tools', 'claude.exe'),
  )
  assert.equal(executableMod.expandExecutablePath('~\\claude.exe', env, home), join(home, 'claude.exe'))
  assert.equal(executableMod.expandExecutablePath('~', env, home), home)
  assert.equal(executableMod.expandExecutablePath('%MY_BIN%/claude.exe', env, home), `${env.MY_BIN}/claude.exe`)
  assert.equal(executableMod.expandExecutablePath('${MY_BIN}/claude.exe', env, home), `${env.MY_BIN}/claude.exe`)
  assert.equal(executableMod.expandExecutablePath('%NOT_SET%/claude.exe', env, home), '%NOT_SET%/claude.exe')
  assert.deepEqual(
    executableMod.resolveClaudeExecutable('~/x/claude.exe', { env, home }),
    { path: join(home, 'x', 'claude.exe'), source: 'config', detail: `pathToClaudeCodeExecutable=${join(home, 'x', 'claude.exe')}` },
  )
  assert.deepEqual(executableMod.resolveClaudeExecutable(undefined, {
    home, env: { PATH: '' }, isFile: () => false, readDir: () => [], sdkBundled: () => undefined,
  }), { source: 'none' })
})

test('executable: VS Code-family extension discovery picks the newest bundled binary', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  fakeVscodeExtension(home, { root: '.vscode/extensions', version: '2.1.358' })
  fakeVscodeExtension(home, { root: '.vscode-insiders/extensions', version: '2.9.9' })
  const newest = fakeVscodeExtension(home, { root: '.cursor/extensions', version: '2.10.0' })
  // Non-claude extensions and an extension folder missing its binary are ignored.
  mkdirSync(join(home, '.vscode', 'extensions', 'someone.other-9.9.9'), { recursive: true })
  mkdirSync(join(home, '.vscode-insiders', 'extensions', 'anthropic.claude-code-9.9.9-win32-x64', 'resources'), { recursive: true })
  assert.equal(executableMod.vscodeExtensionExecutable({ home }), newest)
  assert.equal(executableMod.vscodeExtensionExecutable({ home: mkdtempSync(join(tmpdir(), 'dsh-cc-home-')) }), undefined)
})

test('executable: precedence — explicit config > VS Code extension > SDK bundled > PATH > none', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const ext = fakeVscodeExtension(home, { version: '2.1.358' })
  const binDir = join(home, 'pathbin')
  const nativeName = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const onPath = join(binDir, nativeName)
  const sdk = join(home, 'sdk', nativeName)
  const env = { PATH: binDir, PATHEXT: '.EXE' }
  const isFile = (file) => file === onPath || existsSync(file)
  const common = { home, env, isFile, canExecute: () => true }

  assert.equal(executableMod.resolveClaudeExecutable('~/explicit/claude', common).source, 'config')
  assert.deepEqual(executableMod.resolveClaudeExecutable(undefined, { ...common, sdkBundled: () => sdk }), {
    path: ext, source: 'vscode-extension', detail: `VS Code extension binary: ${ext}`,
  })

  const emptyHome = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const noExt = { ...common, home: emptyHome }
  assert.deepEqual(executableMod.resolveClaudeExecutable(undefined, { ...noExt, sdkBundled: () => sdk }), {
    path: sdk, source: 'sdk-bundled', detail: `Claude Agent SDK bundled binary: ${sdk}`,
  })
  assert.deepEqual(executableMod.resolveClaudeExecutable(undefined, { ...noExt, sdkBundled: () => undefined }), {
    path: onPath, source: 'path', detail: `claude on PATH: ${onPath}`,
  })
  // Real SDK bundled lookup (repo node_modules has the platform package installed).
  const realSdk = executableMod.sdkBundledExecutable()
  assert.ok(realSdk === undefined || realSdk.endsWith(nativeName), `unexpected SDK binary path: ${realSdk}`)
})

test('executable: PATH lookup prefers a native claude executable over a Windows script shim', () => {
  if (process.platform !== 'win32') return
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const shimDir = join(home, 'shim')
  const exeDir = join(home, 'exe')
  const shim = join(shimDir, 'claude.cmd')
  const exe = join(exeDir, 'claude.exe')
  const isFile = (file) => file === shim || file === exe
  const env = { PATH: [shimDir, exeDir].join(delimiter), PATHEXT: '.EXE;.CMD' }
  assert.deepEqual(executableMod.claudeOnPath({ env, isFile }), { path: exe, native: true })
  const shimEnv = { PATH: shimDir, PATHEXT: '.EXE;.CMD' }
  assert.deepEqual(executableMod.claudeOnPath({ env: shimEnv, isFile }), { path: shim, native: false })
  // A shim-only PATH never hands the shim to the SDK (Node cannot spawn it directly).
  const resolved = executableMod.resolveClaudeExecutable(undefined, {
    home, env: shimEnv, isFile, sdkBundled: () => undefined,
  })
  assert.equal(resolved.source, 'path')
  assert.equal(resolved.path, undefined)
  assert.equal(resolved.pathCommand, shim)
})

// ---------------------------------------------------------------------------
// Host plugin: foreground delegation
// ---------------------------------------------------------------------------
test('foreground: follows 0.3 main model/effort + workingDirectory; passes SDK options', async () => {
  const wdCalls = []
  const m = mount({
    workingDirectory: {
      get(session) {
        wdCalls.push(session)
        return workDir
      },
    },
  })
  scripted(successStream)

  const agent = makeAgent({ id: 'session-1', current: { model: 'claude-opus-4-6', reasoningEffort: 'high' } })
  const result = await m.claudeCode.execute({ task: 'do it' }, makeExec(agent))

  assert.equal(queryCalls.length, 1)
  const [{ prompt, options }] = queryCalls
  assert.equal(prompt, 'do it')
  assert.equal(wdCalls.length, 1)
  assert.equal(wdCalls[0], agent.session, 'workingDirectory.get got exec.agent.session')
  assert.equal(options.cwd, workDir)
  assert.equal(options.model, 'sonnet') // opus main -> sonnet delegate
  assert.equal(options.effort, 'high')
  assert.equal(options.permissionMode, 'acceptEdits')
  assert.equal(options.maxTurns, 100)
  assert.equal(options.includePartialMessages, true)
  assert.equal(options.pathToClaudeCodeExecutable, fakeClaude)
  assert.equal(options.env.CLAUDE_AGENT_SDK_CLIENT_APP, 'dsh-claude-code/0.8.0')
  assert.ok(options.abortController instanceof AbortController)
  assert.equal(options.outputFormat, undefined)
  assert.equal(options.systemPrompt, undefined)
  assert.equal(options.thinking, undefined)
  assert.equal(options.maxThinkingTokens, undefined)
  assert.equal(options.resume, undefined)
  // 0.1.x fields that no longer exist on the 0.3 surface.
  assert.equal('allowDangerouslySkipPermissions' in options, false)
  assert.equal('agents' in options, false)

  assert.deepEqual(result, {
    ok: true,
    output: 'Hello',
    sessionId: 'claude-session-1',
    costUsd: 0.12,
    inputTokens: 10,
    outputTokens: 20,
    toolsUsed: ['Read'],
    durationMs: 4250,
    numTurns: 3,
  })
  const rendered = m.claudeCode.output.render({}, result)[0].text
  assert.match(rendered, /turns: 3/)
  assert.match(rendered, /cost: \$0\.1200/)
  assert.match(rendered, /tokens: 10 in \/ 20 out/)
})

test('foreground: explicit args win; follow switches off fall back to config; no 0.3 cwd leaks', async () => {
  // followMain* off: config.model/config.effort are the defaults.
  const m = mount({
    config: { model: 'haiku', effort: 'low', followMainModel: false, followMainEffort: false, cwd: overrideDir },
  })
  scripted(successStream)
  await m.claudeCode.execute(
    { task: 'defaults' },
    makeExec(makeAgent({ current: { model: 'claude-opus-4-6', reasoningEffort: 'max' } })),
  )
  let options = queryCalls.at(-1).options
  assert.equal(options.cwd, overrideDir) // config.cwd beats the session working directory
  assert.equal(options.model, 'haiku')
  assert.equal(options.effort, 'low')

  // Every per-call override applies and wins over follow-main / config.
  const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }
  await m.claudeCode.execute(
    {
      task: 'overrides',
      model: 'claude-fable-5-2',
      effort: 'xhigh',
      cwd: workDir,
      permissionMode: 'plan',
      maxTurns: 7,
      resume: 'sess-prev',
      allowedTools: ['Read', 'Edit'],
      maxBudgetUsd: 2,
      thinkingMode: 'adaptive',
      appendSystemPrompt: 'be terse',
      proxy: 'http://127.0.0.1:7890',
      outputSchema: schema,
    },
    makeExec(makeAgent()),
  )
  options = queryCalls.at(-1).options
  assert.equal(options.cwd, workDir)
  assert.equal(options.model, 'claude-fable-5-2')
  assert.equal(options.effort, 'xhigh')
  assert.equal(options.permissionMode, 'plan')
  assert.equal(options.maxTurns, 7)
  assert.equal(options.resume, 'sess-prev')
  assert.deepEqual(options.allowedTools, ['Read', 'Edit'])
  assert.equal(options.maxBudgetUsd, 2)
  assert.deepEqual(options.thinking, { type: 'adaptive' })
  assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', append: 'be terse' })
  assert.deepEqual(options.outputFormat, { type: 'json_schema', schema })
  assert.equal(options.env.HTTPS_PROXY, 'http://127.0.0.1:7890')
  assert.equal(options.env.HTTP_PROXY, 'http://127.0.0.1:7890')
  assert.equal(options.env.ALL_PROXY, 'http://127.0.0.1:7890')
  assert.equal(typeof options.env.NO_PROXY, 'string')
})

test('foreground: configuration-only options (proxy, subagents, bypass switch, thinkingMode) reach the SDK', async () => {
  const proxy = 'http://127.0.0.1:7890'
  const m = mount({
    config: {
      proxy,
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      thinkingMode: 'disabled',
      maxBudgetUsd: 5,
      appendSystemPrompt: 'config prompt',
      allowedTools: ['Read'],
      subagents: {
        reviewer: { description: 'reviews code', prompt: 'review carefully', tools: ['Read'], model: 'haiku', maxTurns: 4 },
        ignored: { description: 'missing prompt' },
      },
    },
  })
  scripted(successStream)
  await m.claudeCode.execute({ task: 'config options' }, makeExec(makeAgent()))
  const { options } = queryCalls.at(-1)
  assert.equal(options.permissionMode, 'bypassPermissions')
  assert.equal(options.allowDangerouslySkipPermissions, true)
  assert.deepEqual(options.thinking, { type: 'disabled' })
  assert.equal(options.maxBudgetUsd, 5)
  assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', append: 'config prompt' })
  assert.deepEqual(options.allowedTools, ['Read'])
  assert.equal(options.env.HTTPS_PROXY, proxy)
  assert.deepEqual(options.agents, {
    reviewer: { description: 'reviews code', prompt: 'review carefully', tools: ['Read'], model: 'haiku', maxTurns: 4 },
  })

  // Per-call proxy overrides the configured proxy.
  await m.claudeCode.execute({ task: 'own proxy', proxy: 'http://127.0.0.1:9999' }, makeExec(makeAgent()))
  assert.equal(queryCalls.at(-1).options.env.HTTPS_PROXY, 'http://127.0.0.1:9999')
})

test('foreground: structured-only output and legacy maxThinkingTokens', async () => {
  const m = mount()
  scripted(() => (async function* () {
    yield {
      type: 'result',
      subtype: 'success',
      result: '',
      session_id: 'sess-2',
      total_cost_usd: 0.01,
      num_turns: 1,
      duration_ms: 10,
      usage: { input_tokens: 3, output_tokens: 4 },
      structured_output: { answer: '42' },
    }
  })())
  const result = await m.claudeCode.execute(
    { task: 'q', maxThinkingTokens: 4096 },
    makeExec(makeAgent()),
  )
  assert.deepEqual(result.structuredOutput, { answer: '42' })
  assert.equal(result.output, JSON.stringify({ answer: '42' }, null, 2))
  const { options } = queryCalls.at(-1)
  assert.equal(options.maxThinkingTokens, 4096)
  assert.equal(options.thinking, undefined)
  const rendered = m.claudeCode.output.render({}, result)[0].text
  assert.match(rendered, /structured output:/)
})

test('foreground: legacy fallbacks — session.header.cwd, modelSelection projection, agent.options', async () => {
  // (a) No workingDirectory service: session.header.cwd + agent.model.current().
  const a = mount()
  scripted(successStream)
  await a.claudeCode.execute(
    { task: 'header cwd' },
    makeExec(makeAgent({ current: { model: 'claude-fable-5-2', reasoningEffort: 'medium' } })),
  )
  let options = queryCalls.at(-1).options
  assert.equal(options.cwd, headerDir)
  assert.equal(options.model, 'opus') // fable main -> opus delegate
  assert.equal(options.effort, 'medium')

  // (b) No agent.model: sessionProjections.stateOf(session, 'modelSelection'), pending first.
  const seen = []
  const b = mount({
    projections: {
      stateOf(session, key) {
        seen.push({ session, key })
        return {
          pending: { model: 'claude-sonnet-4-5', reasoningEffort: 'low' },
          lastUsed: { model: 'claude-opus-4-6', reasoningEffort: 'max' },
        }
      },
    },
  })
  const legacySession = { meta: { cwd: overrideDir } }
  await b.claudeCode.execute({ task: 'projection' }, makeExec(makeAgent({ session: legacySession })))
  options = queryCalls.at(-1).options
  assert.equal(seen.length, 1)
  assert.equal(seen[0].session, legacySession)
  assert.equal(seen[0].key, 'modelSelection')
  assert.equal(options.model, 'sonnet')
  assert.equal(options.effort, 'low')
  assert.equal(options.cwd, overrideDir) // retired session.meta.cwd still read as fallback

  // (c) Pending null -> lastUsed wins.
  const c = mount({
    projections: {
      stateOf: () => ({
        pending: null,
        lastUsed: { model: 'claude-opus-4-6', reasoningEffort: 'high' },
      }),
    },
  })
  await c.claudeCode.execute({ task: 'lastUsed' }, makeExec(makeAgent({ session: { header: { cwd: headerDir } } })))
  options = queryCalls.at(-1).options
  assert.equal(options.model, 'sonnet') // opus main -> sonnet delegate
  assert.equal(options.effort, 'high')

  // (d) No model service and no projections: creation-time agent.options (model, effort, cwd).
  // `session: {}` stands for an old host whose session had neither header nor meta.
  const d = mount()
  await d.claudeCode.execute(
    { task: 'options' },
    makeExec(makeAgent({ session: {}, options: { model: 'claude-opus-4-6', reasoningEffort: 'max', cwd: overrideDir } })),
  )
  options = queryCalls.at(-1).options
  assert.equal(options.model, 'sonnet')
  assert.equal(options.effort, 'max')
  assert.equal(options.cwd, overrideDir)
})

test('foreground: unset pathToClaudeCodeExecutable auto-detects the VS Code extension binary, else the SDK bundled one', async () => {
  // No explicit executable: discovery finds the newest VS Code extension binary.
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  fakeVscodeExtension(home, { root: '.vscode/extensions', version: '2.1.300' })
  const newest = fakeVscodeExtension(home, { root: '.vscode/extensions', version: '2.1.358' })
  const m = mount({ config: { pathToClaudeCodeExecutable: undefined } })
  scripted(successStream)
  await withHome(home, async () => {
    await m.claudeCode.execute({ task: 'auto exe' }, makeExec(makeAgent()))
  })
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, newest)

  // No VS Code extension: discovery falls through to the SDK's own bundled binary.
  const emptyHome = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const sdkBinary = executableMod.sdkBundledExecutable()
  assert.ok(sdkBinary, 'the SDK platform package with its bundled binary must be installed')
  scripted(successStream)
  await withHome(emptyHome, async () => {
    await m.claudeCode.execute({ task: 'sdk exe' }, makeExec(makeAgent()))
  })
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, sdkBinary)
})

test('foreground: per-call pathToClaudeCodeExecutable overrides the plugin config', async () => {
  const alt = join(root, process.platform === 'win32' ? 'claude-alt.exe' : 'claude-alt')
  writeFileSync(alt, '')
  if (process.platform !== 'win32') chmodSync(alt, 0o755)
  const m = mount()
  scripted(successStream)
  await m.claudeCode.execute({ task: 'alt exe', pathToClaudeCodeExecutable: alt }, makeExec(makeAgent()))
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, alt)

  // Expansion applies to the per-call argument too (quotes + ~).
  scripted(successStream)
  await m.claudeCode.execute(
    { task: 'quoted exe', pathToClaudeCodeExecutable: `"${alt}"` },
    makeExec(makeAgent()),
  )
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, alt)

  // A missing per-call path fails preflight like a bad configured path.
  await assert.rejects(
    m.claudeCode.execute({ task: 'bad', pathToClaudeCodeExecutable: join(root, 'missing.exe') }, makeExec(makeAgent())),
    /claude executable not found.*\(configured pathToClaudeCodeExecutable does not exist/,
  )
})

test('foreground: a Windows .cmd shim as pathToClaudeCodeExecutable is rejected with an actionable error', async () => {
  if (process.platform !== 'win32') return
  const shim = join(root, 'claude-shim.cmd')
  writeFileSync(shim, '')
  const m = mount({ config: { pathToClaudeCodeExecutable: shim } })
  await assert.rejects(
    m.claudeCode.execute({ task: 'shim' }, makeExec(makeAgent())),
    /cannot run a \.cmd\/\.bat\/\.ps1 shim/,
  )
})

test('foreground: volatile pathToClaudeCodeExecutable ref is read live (Plugins page save applies without restart)', async () => {
  const alt = join(root, process.platform === 'win32' ? 'claude-volatile.exe' : 'claude-volatile')
  writeFileSync(alt, '')
  if (process.platform !== 'win32') chmodSync(alt, 0o755)
  let current = fakeClaude
  // A standalone volatile-shaped handle (no schema needed here) reproduces the
  // ref the loader hands the plugin for a `.volatile()` field.
  const ref = { get: () => current }
  const m = mount({ config: { pathToClaudeCodeExecutable: ref } })
  scripted(successStream)
  await m.claudeCode.execute({ task: 'before save' }, makeExec(makeAgent()))
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, fakeClaude)

  // The Plugins-page form commits a new value into the same reference.
  current = alt
  scripted(successStream)
  await m.claudeCode.execute({ task: 'after save' }, makeExec(makeAgent()))
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, alt)

  // Clearing the override (get() -> undefined) falls back to auto-detection.
  current = undefined
  scripted(successStream)
  const home = mkdtempSync(join(tmpdir(), 'dsh-cc-home-'))
  const ext = fakeVscodeExtension(home, { version: '2.1.358' })
  await withHome(home, async () => {
    await m.claudeCode.execute({ task: 'after clear' }, makeExec(makeAgent()))
  })
  assert.equal(queryCalls.at(-1).options.pathToClaudeCodeExecutable, ext)
})

// ---------------------------------------------------------------------------
// Host plugin: foreground failures / preflight / abort
// ---------------------------------------------------------------------------
test('foreground: SDK errors map to actionable messages; preflight rejects bad config', async () => {
  const m = mount()

  scripted(() => (async function* () {
    throw new Error('authentication_failed: invalid api key')
  })())
  await assert.rejects(
    m.claudeCode.execute({ task: 'auth' }, makeExec(makeAgent())),
    /认证失败.*authentication_failed: invalid api key/,
  )

  // Failure reported inside a terminal result message.
  scripted(() => (async function* () {
    yield {
      type: 'result',
      subtype: 'error_during_execution',
      session_id: 's',
      num_turns: 1,
      duration_ms: 5,
      errors: ['rate_limit exceeded'],
    }
  })())
  await assert.rejects(
    m.claudeCode.execute({ task: 'rate' }, makeExec(makeAgent())),
    /暂时限流.*rate_limit exceeded/,
  )

  // Success subtype with no text and no structured output.
  scripted(() => (async function* () {
    yield {
      type: 'result',
      subtype: 'success',
      result: '',
      session_id: 's',
      num_turns: 1,
      duration_ms: 5,
      usage: {},
    }
  })())
  await assert.rejects(m.claudeCode.execute({ task: 'empty' }, makeExec(makeAgent())), /returned no output/)

  // Preflight: missing cwd.
  await assert.rejects(
    m.claudeCode.execute({ task: 'bad cwd', cwd: join(root, 'missing-dir') }, makeExec(makeAgent())),
    /cwd does not exist/,
  )
  // Preflight: bypassPermissions requires the explicit switch.
  await assert.rejects(
    m.claudeCode.execute({ task: 'bypass', permissionMode: 'bypassPermissions' }, makeExec(makeAgent())),
    /allowDangerouslySkipPermissions/,
  )
  // Preflight: configured executable missing.
  const badExe = mount({ config: { pathToClaudeCodeExecutable: join(root, 'no-claude-here') } })
  await assert.rejects(
    badExe.claudeCode.execute({ task: 'bad exe' }, makeExec(makeAgent())),
    /claude executable not found/,
  )

  // Foreground abort through the tool invocation signal.
  scripted(waitForAbort)
  const ac = new AbortController()
  const pending = m.claudeCode.execute({ task: 'abort me' }, makeExec(makeAgent(), ac.signal))
  setTimeout(() => ac.abort(), 5)
  await assert.rejects(pending, /claude_code aborted/)
})

// ---------------------------------------------------------------------------
// Host plugin: background jobs (0.3 seams + tracker + remote)
// ---------------------------------------------------------------------------
test('background: 0.3 jobs.start contract, streamed output, tracker/remote reads, owner isolation', async () => {
  const jobs = makeFakeJobs()
  const m = mount({ jobs })
  scripted(successStream)

  const exec = makeExec(
    makeAgent({ id: 'session-1', current: { model: 'claude-opus-4-6', reasoningEffort: 'high' } }),
    undefined,
    'call-bg-1',
  )
  const started = await m.claudeCode.execute({ task: '  background   task  ', run_in_background: true }, exec)
  assert.deepEqual(started, { kind: 'background', jobId: 'claude-code-job-1' })

  assert.equal(jobs.started.length, 1)
  const { spec, hooks, appends, handle } = jobs.started[0]
  // 0.3 JobSpec shape.
  assert.equal(spec.kind, 'claude-code')
  assert.equal(spec.label, 'background task')
  assert.equal(spec.owner, 'session-1') // SessionId string, not the Agent object
  assert.deepEqual(spec.toolCall, { callId: 'call-bg-1', rootCallId: 'call-bg-1' })
  assert.equal(typeof handle.id, 'string')
  // 0.3 JobHooks shape: only cancel + done (no readOutput).
  assert.deepEqual(Object.keys(hooks).sort(), ['cancel', 'done'])
  assert.equal(typeof hooks.cancel, 'function')
  assert.ok(hooks.done instanceof Promise)

  const outcome = await hooks.done
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.detail, '$0.12 · 3 turns · 0m4s')
  assert.equal('result' in outcome, false, 'streamed text must not be duplicated as result')
  assert.equal('output' in outcome, false, '0.1.x output field is gone')
  // The producer streamed into handle.append(text, { channel: 'stdout' }).
  assert.deepEqual(appends.map((entry) => entry.text), ['Hel', 'lo', '\n[tool] Read\n'])
  assert.ok(appends.every((entry) => entry.options?.channel === 'stdout'))

  await new Promise((resolve) => setImmediate(resolve))
  const rows = await m.remote.listJobs('session-1')
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.jobId, 'claude-code-job-1')
  assert.equal(row.status, 'completed')
  assert.equal(row.model, 'sonnet') // followed the opus main session
  assert.equal(row.label, 'background task')
  assert.equal(row.task, '  background   task  ')
  assert.equal(row.claudeSessionId, 'claude-session-1')
  assert.equal(row.costUsd, 0.12)
  assert.equal(row.numTurns, 3)
  assert.equal(row.durationMs, 4250)
  assert.equal(row.finalOutput, 'Hello')
  assert.equal(typeof row.startedAt, 'number')
  assert.equal(typeof row.finishedAt, 'number')

  // Panel's absolute-offset text reads (independent of the model stream).
  const read = await m.remote.readOutput('session-1', 'claude-code-job-1', 0)
  assert.equal(read.text, 'Hello\n[tool] Read\n')
  assert.equal(read.nextOffset, read.text.length)
  assert.equal(read.status, 'completed')
  const tail = await m.remote.readOutput('session-1', 'claude-code-job-1', read.nextOffset)
  assert.equal(tail.text, '')
  assert.equal(tail.nextOffset, read.nextOffset)

  // Panel's structured event stream.
  const ev = await m.remote.readEvents('session-1', 'claude-code-job-1', 0)
  assert.equal(ev.status, 'completed')
  assert.deepEqual(ev.events.map((event) => event.type), ['text', 'thinking', 'tool_use', 'tool_result', 'result'])
  assert.deepEqual(ev.events[0], { type: 'text', text: 'Hello' })
  assert.deepEqual(ev.events[1], { type: 'thinking', thinking: 'pondering', signature: 'sig-1' })
  assert.deepEqual(ev.events[2], { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'a.txt' } })
  assert.deepEqual(ev.events[3], { type: 'tool_result', tool_use_id: 'tool-1', content: 'contents of a' })
  assert.deepEqual(ev.events[4], { type: 'result', text: 'Hello', costUsd: 0.12, numTurns: 3, durationMs: 4250 })
  assert.equal(ev.nextOffset, 5)
  const noMore = await m.remote.readEvents('session-1', 'claude-code-job-1', 5)
  assert.deepEqual(noMore.events, [])

  // Owner isolation: another session cannot list, read, or cancel this job.
  assert.deepEqual(await m.remote.listJobs('session-2'), [])
  await assert.rejects(m.remote.readOutput('session-2', 'claude-code-job-1', 0), /does not belong to this session/)
  await assert.rejects(m.remote.readEvents('session-2', 'claude-code-job-1', 0), /does not belong to this session/)
  await assert.rejects(m.remote.cancel('session-2', 'claude-code-job-1'), /does not belong to this session/)
  assert.equal(await m.remote.cancel('session-1', 'claude-code-job-1'), 'already-finished')
})

test('background: result delivered when nothing streamed; blank task still gets a label', async () => {
  const jobs = makeFakeJobs()
  const m = mount({ jobs })
  scripted(() => (async function* () {
    yield {
      type: 'result',
      subtype: 'success',
      result: 'final only',
      session_id: 'sess-r',
      total_cost_usd: 0.02,
      num_turns: 1,
      duration_ms: 1000,
      usage: { input_tokens: 1, output_tokens: 2 },
    }
  })())

  const started = await m.claudeCode.execute(
    { task: '   ', run_in_background: true },
    makeExec(makeAgent({ id: 'session-blank' })),
  )
  assert.equal(started.kind, 'background')
  assert.equal(started.jobId, 'claude-code-job-1')

  const { spec, appends, hooks } = jobs.started[0]
  assert.equal(spec.owner, 'session-blank')
  assert.equal(spec.label, 'claude-code') // LocalJobRegistry rejects an empty label
  assert.deepEqual(appends, [])

  const outcome = await hooks.done
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.result, 'final only')
  assert.equal('output' in outcome, false)
  assert.equal(outcome.detail, '$0.02 · 1 turns · 0m1s')

  await new Promise((resolve) => setImmediate(resolve))
  const rows = await m.remote.listJobs('session-blank')
  assert.equal(rows[0].status, 'completed')
  assert.equal(rows[0].finalOutput, 'final only')
  assert.equal(rows[0].model, 'sonnet')
})

test('background: SDK failure and timeout settle as failed with actionable detail', async () => {
  const jobs = makeFakeJobs()
  const m = mount({ jobs })

  scripted(() => (async function* () {
    throw new Error('rate_limit: too many requests')
  })())
  await m.claudeCode.execute({ task: 'fail', run_in_background: true }, makeExec(makeAgent({ id: 's-fail' })))
  const failed = await jobs.started[0].hooks.done
  assert.equal(failed.status, 'failed')
  assert.match(failed.detail, /暂时限流/)
  assert.match(failed.detail, /rate_limit: too many requests/)
  assert.equal('result' in failed, false)

  await new Promise((resolve) => setImmediate(resolve))
  const failRows = await m.remote.listJobs('s-fail')
  assert.equal(failRows[0].status, 'failed')
  assert.match(failRows[0].failureDetail, /rate_limit: too many requests/)
  assert.equal(failRows[0].finalOutput, '')

  // Hard timeout aborts the run and reports timed out (not just "aborted").
  scripted(waitForAbort)
  const keepAlive = setInterval(() => {}, 1000) // timers are unref'd inside the plugin
  try {
    const mTo = mount({ jobs, config: { timeoutMs: 30, warnTimeoutMs: 0 } })
    await mTo.claudeCode.execute({ task: 'slow', run_in_background: true }, makeExec(makeAgent({ id: 's-timeout' })))
    const timedOut = await jobs.started[1].hooks.done
    assert.equal(timedOut.status, 'failed')
    assert.equal(timedOut.detail, 'timed out after 30ms')

    await new Promise((resolve) => setImmediate(resolve))
    const rows = await mTo.remote.listJobs('s-timeout')
    assert.equal(rows[0].status, 'failed')
    assert.equal(rows[0].failureDetail, 'timed out after 30ms')
  } finally {
    clearInterval(keepAlive)
  }

  // No jobs service mounted: the background path fails fast.
  const noJobs = mount()
  await assert.rejects(
    noJobs.claudeCode.execute({ task: 'x', run_in_background: true }, makeExec(makeAgent())),
    /background jobs unavailable/,
  )
})

test('background: UI cancel and hooks.cancel settle as killed and stay idempotent', async () => {
  const jobs = makeFakeJobs()
  const m = mount({ jobs })
  scripted(waitForAbort)

  // UI cancellation through claudeCode/cancel.
  const a = await m.claudeCode.execute({ task: 'ui cancel', run_in_background: true }, makeExec(makeAgent({ id: 's-cancel' })))
  await new Promise((resolve) => setImmediate(resolve))
  let rows = await m.remote.listJobs('s-cancel')
  assert.equal(rows[0].status, 'running')
  assert.equal(rows[0].jobId, a.jobId)
  assert.equal(await m.remote.cancel('s-cancel', a.jobId), 'requested')
  const uiOutcome = await jobs.started[0].hooks.done
  assert.equal(uiOutcome.status, 'killed')
  assert.equal(uiOutcome.detail, 'cancelled by user (UI)')
  assert.equal('result' in uiOutcome, false)
  await new Promise((resolve) => setImmediate(resolve))
  rows = await m.remote.listJobs('s-cancel')
  assert.equal(rows[0].status, 'killed')
  assert.equal(rows[0].failureDetail, 'cancelled by user (UI)')
  assert.equal(await m.remote.cancel('s-cancel', a.jobId), 'already-finished')

  // Registry-side cancellation through hooks.cancel (job_kill / owner teardown).
  const b = await m.claudeCode.execute({ task: 'hooks cancel', run_in_background: true }, makeExec(makeAgent({ id: 's-cancel-2' })))
  jobs.started[1].hooks.cancel('job_kill')
  const killOutcome = await jobs.started[1].hooks.done
  assert.equal(killOutcome.status, 'killed')
  assert.equal(killOutcome.detail, 'cancelled')
  // cancel is idempotent and a settled job refuses later cancellation.
  jobs.started[1].hooks.cancel('again')
  assert.equal(await m.remote.cancel('s-cancel-2', b.jobId), 'already-finished')
  await new Promise((resolve) => setImmediate(resolve))
  const rowsB = await m.remote.listJobs('s-cancel-2')
  assert.equal(rowsB[0].status, 'killed')
  assert.equal(rowsB[0].failureDetail, 'cancelled')
})

// ---------------------------------------------------------------------------
// Host plugin: the REAL 0.3 LocalJobRegistry (not the fake above)
// ---------------------------------------------------------------------------
test('background: real 0.3 LocalJobRegistry end-to-end (owner, ring, result, kill, events)', async () => {
  // A root context hosting the real registry plus the live-owner lookup the
  // registry resolves `spec.owner` through (`ctx.agents.get(sessionId)`).
  const regCtx = new Context()
  const sessionLog = []
  const ownerAgent = {
    id: 'session-real',
    ctx: regCtx,
    session: { append(type, data) { sessionLog.push({ type, data }) } },
  }
  regCtx.provide('agents', {
    get: (sessionId) => (sessionId === 'session-real' ? ownerAgent : undefined),
  })
  const registry = new LocalJobRegistry(regCtx, {
    maxConcurrentJobsPerOwner: 4,
    retainBytes: 1_000_000,
    settledRetainBytes: 1_000_000,
    pumpPollMs: 50,
  })
  const detachController = registry.attachController('runtime-test')
  const heard = []
  const stopEvents = registry.events.subscribe({ owners: 'all' }, (event) => heard.push(event))
  try {
    const m = mount({ jobs: registry })

    // Streamed run: text lands in the registry ring; outcome has no result.
    scripted(successStream)
    const started = await m.claudeCode.execute(
      { task: 'real registry run', run_in_background: true },
      makeExec(makeAgent({ id: 'session-real' }), undefined, 'call-real-1'),
    )
    assert.match(started.jobId, /^claude-code-[0-9a-f]{16}$/)

    const settled = await registry.wait(started.jobId, 2000, 'session-real')
    assert.equal(settled.kind, 'claude-code')
    assert.equal(settled.label, 'real registry run')
    assert.equal(settled.owner, 'session-real')
    assert.equal(settled.status, 'completed')
    assert.equal(settled.detail, '$0.12 · 3 turns · 0m4s')
    assert.equal(typeof settled.finishedAt, 'number')
    const streamed = 'Hello\n[tool] Read\n'
    assert.equal(settled.output.total, Buffer.byteLength(streamed, 'utf8'))

    // The model-facing consuming read: stdout chunks, no result (already streamed).
    const read = registry.read(started.jobId, 'session-real')
    assert.equal(read.lossy, false)
    assert.equal(read.result, undefined)
    assert.equal(read.chunks.map((chunk) => chunk.text).join(''), streamed)
    assert.ok(read.chunks.every((chunk) => chunk.channel === 'stdout'))
    assert.equal(read.job.status, 'completed')
    const again = registry.read(started.jobId, 'session-real')
    assert.deepEqual(again.chunks, [])
    assert.equal(again.result, undefined)

    // Observer absolute-offset read of the same ring.
    const at = registry.readAt(started.jobId, 0, 'session-real')
    assert.equal(at.chunks.map((chunk) => chunk.text).join(''), streamed)
    assert.equal(at.next, settled.output.total)

    // The registry recorded the session lifecycle events with our toolCall.
    assert.deepEqual(sessionLog.map((entry) => entry.type), ['job/registered', 'job/settled'])
    assert.equal(sessionLog[0].data.owner, 'session-real')
    assert.equal(sessionLog[0].data.kind, 'claude-code')
    assert.deepEqual(sessionLog[0].data.toolCall, { callId: 'call-real-1', rootCallId: 'call-real-1' })
    assert.equal(sessionLog[1].data.status, 'completed')
    assert.equal(sessionLog[1].data.cause, 'producer')
    assert.equal(sessionLog[1].data.producerReported, true)

    // Real owner fence.
    assert.throws(() => registry.get(started.jobId, 'session-other'), /belongs to another session/)
    assert.deepEqual(registry.list('session-other'), [])
    assert.equal(registry.list('session-real').length, 1)

    // Events: registration then settlement (and output commits in between).
    const eventTypes = heard.map((event) => event.type)
    assert.equal(eventTypes[0], 'registered')
    assert.ok(eventTypes.includes('output'))
    assert.ok(eventTypes.includes('settled'))

    // Result-only run: the registry hands `result` to the first consuming read only.
    scripted(() => (async function* () {
      yield {
        type: 'result',
        subtype: 'success',
        result: 'registry final',
        session_id: 's-real-2',
        total_cost_usd: 0.01,
        num_turns: 1,
        duration_ms: 10,
        usage: {},
      }
    })())
    const second = await m.claudeCode.execute(
      { task: 'result only', run_in_background: true },
      makeExec(makeAgent({ id: 'session-real' })),
    )
    const settled2 = await registry.wait(second.jobId, 2000, 'session-real')
    assert.equal(settled2.status, 'completed')
    assert.equal(settled2.output.total, 0)
    const firstRead = registry.read(second.jobId, 'session-real')
    assert.deepEqual(firstRead.chunks, [])
    assert.equal(firstRead.result, 'registry final')
    assert.equal(registry.read(second.jobId, 'session-real').result, undefined)

    // Registry kill invokes hooks.cancel(reason) and merges the reason into detail.
    scripted(waitForAbort)
    const third = await m.claudeCode.execute(
      { task: 'kill me', run_in_background: true },
      makeExec(makeAgent({ id: 'session-real' })),
    )
    assert.equal(registry.kill(third.jobId, 'session-real', 'job_kill'), 'requested')
    const killed = await registry.wait(third.jobId, 2000, 'session-real')
    assert.equal(killed.status, 'killed')
    assert.match(killed.detail, /cancelled/)
    assert.match(killed.detail, /job_kill/)
    assert.equal(registry.kill(third.jobId, 'session-real'), 'already-finished')

    // Unknown owner session fails at registration (JOB_OWNER_NOT_LIVE), not later.
    await assert.rejects(
      m.claudeCode.execute({ task: 'ghost', run_in_background: true }, makeExec(makeAgent({ id: 'ghost-session' }))),
      /no live agent/,
    )
  } finally {
    stopEvents()
    detachController()
  }
})

// ---------------------------------------------------------------------------
// Client bundle (0.3 browser module loader + client services)
// ---------------------------------------------------------------------------
let clientExportsCache

/** Materialize the built client bundle once, the way the 0.3 shell does. */
async function loadClientExports() {
  if (clientExportsCache !== undefined) return clientExportsCache
  const bundlePath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  let registration
  globalThis.window = { __ModuleLoader__: { load(reg) { registration = reg } } }
  try {
    await import(pathToFileURL(bundlePath).href)
  } finally {
    delete globalThis.window
  }
  assert.ok(registration, 'bundle did not call __ModuleLoader__.load')
  assert.equal(registration.id, 'dsh-claude-code')
  const nodeRequire = createRequire(bundlePath)
  const factoryRequires = []
  const exports = registration.factory((id) => {
    factoryRequires.push(id)
    return nodeRequire(id)
  })
  clientExportsCache = { exports, factoryRequires }
  return clientExportsCache
}

/** Minimal in-memory stand-in for the 0.3 `ctx.jobs` client roster service. */
function makeClientJobsService() {
  const listeners = new Set()
  const rowsBySession = new Map()
  const watchers = new Map()
  let snapshot = { rows: {} }

  function notify() {
    const rows = {}
    for (const [id, list] of rowsBySession) rows[id] = list
    snapshot = { rows }
    for (const listener of [...listeners]) listener()
  }

  return {
    jobs: {
      state: {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
      watchRows(sessionId) {
        watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1)
        let stopped = false
        return () => {
          if (stopped) return
          stopped = true
          const count = (watchers.get(sessionId) ?? 1) - 1
          if (count > 0) {
            watchers.set(sessionId, count)
            return
          }
          watchers.delete(sessionId)
          // ClientJobsModel.rowsDropped: rows leave with the last watcher.
          if (rowsBySession.delete(sessionId)) notify()
        }
      },
    },
    /** ClientJobsModel.rowsReplaced: empty set = absent key, notifies only on change. */
    deliver(sessionId, list) {
      if (list.length === 0) {
        if (!rowsBySession.delete(sessionId)) return
      } else {
        rowsBySession.set(sessionId, list)
      }
      notify()
    },
    watcherCount(sessionId) {
      return watchers.get(sessionId) ?? 0
    },
  }
}

/** Connection stub answering the panel's `claudeCode/*` unary RPCs. */
function makeClientConnection() {
  const calls = []
  const rpc = {
    async call(_channel, endpoint, payload) {
      calls.push({ endpoint, payload })
      switch (endpoint) {
        case 'claudeCode/listJobs':
          return { ok: true, value: [] }
        case 'claudeCode/readOutput':
          return { ok: true, value: { text: '', nextOffset: 0, truncated: false, status: 'completed' } }
        case 'claudeCode/readEvents':
          return { ok: true, value: { events: [], nextOffset: 0, truncated: false, status: 'completed' } }
        case 'claudeCode/usage':
          return {
            ok: true,
            value: {
              ok: true,
              loggedIn: true,
              error: null,
              subscription: { type: 'max', rateLimitTier: '20x', billingType: null },
              fiveHour: null,
              sevenDay: null,
              limits: [],
              advice: 'normal',
              cache: { fetchedAt: null, ageMinutes: null, maybeStale: false },
              warnings: [],
            },
          }
        case 'claudeCode/cancel':
          return { ok: true, value: 'requested' }
        default:
          return { ok: false, error: { code: 'unknown', message: endpoint } }
      }
    },
  }
  return { connection: { rpc }, calls }
}

/** Run the bundle's apply() against fake 0.3 client services. */
function mountClientPlugin(exports, { jobs, connection, configForms }) {
  const registered = []
  const injected = []
  const context = {
    jobs,
    connection,
    ...(configForms !== undefined ? { configForms } : {}),
    slots: {
      inject(key, callback) {
        injected.push(key)
        return callback()
      },
      register(options, component) {
        registered.push({ options, component })
        return () => {}
      },
    },
    // Cordis optional-service child scope: the fake has every service at once.
    inject(deps, callback) {
      return callback(context)
    },
  }
  exports.apply(context)
  return { registered, injected }
}

/** In-memory stand-in for the 0.3 `configForms` service and its shared ConfigForm. */
function makeClientConfigForms({ initial = {}, user = {}, writable = true, reject = false } = {}) {
  const listeners = new Set()
  let snapshot = {
    status: 'ready',
    value: { ...initial },
    base: {},
    user: { ...user },
    revision: 0,
    writable,
  }
  const calls = []
  const form = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async mutate(ops, expectedRevision) {
      calls.push({ ops, expectedRevision })
      if (reject) return false
      const value = { ...snapshot.value }
      const nextUser = { ...snapshot.user }
      for (const op of ops) {
        if (op.path.length !== 1) continue
        const field = op.path[0]
        if (op.op === 'set') {
          value[field] = op.value
          nextUser[field] = op.value
        } else {
          delete value[field]
          delete nextUser[field]
        }
      }
      snapshot = { ...snapshot, value, user: nextUser, revision: (snapshot.revision ?? 0) + 1 }
      for (const listener of [...listeners]) listener()
      return true
    },
    async set(field, value) { return form.mutate([{ op: 'set', path: [field], value }]) },
    async unset(field) { return form.mutate([{ op: 'unset', path: [field] }]) },
  }
  const requested = []
  const configForms = {
    get(id) {
      requested.push(id)
      return form
    },
  }
  return { configForms, form, calls, requested, snapshot: () => snapshot }
}

test('client bundle: 0.3 loader wrapper, seed-only requires, apply() registers the conversation.view tab', async () => {
  const bundlePath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  const source = readFileSync(bundlePath, 'utf8')
  assert.ok(source.startsWith('window.__ModuleLoader__.load({'), 'bundle must be wrapped in __ModuleLoader__.load')

  // Every require must resolve through the 0.3 browser seed table (static
  // modules + the immediately-loaded ui-react `provides` ids).
  const seed = [
    '@deepseek-ai/cordis',
    'zod',
    '@deepseek-ai/dsh-client-store',
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@tanstack/react-virtual',
  ]
  const required = [...new Set([...source.matchAll(/require\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]))]
  assert.ok(required.length > 0, 'bundle should have external requires')
  for (const id of required) assert.ok(seed.includes(id), `bundle requires non-seed module: ${id}`)

  const { exports, factoryRequires } = await loadClientExports()
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(exports.inject, ['jobs', 'slots', 'connection'])
  assert.deepEqual([...new Set(factoryRequires)].sort(), ['react', 'react/jsx-runtime'])

  // apply() against the 0.3 client services. Without the optional settings
  // service (`configForms`) only the monitor tab registers.
  const { jobs } = makeClientJobsService()
  const { connection } = makeClientConnection()
  const bare = mountClientPlugin(exports, { jobs, connection })
  assert.deepEqual(bare.injected, ['conversation.view'])
  assert.equal(bare.registered.length, 1)
  const { options, component } = bare.registered[0]
  assert.equal(options.name, 'conversation.view')
  assert.equal(options.id, 'claude-code')
  assert.equal(options.order, 100)
  assert.equal(options.label(), 'Claude Code')
  assert.equal(typeof component, 'function')

  // With `configForms` present the bundle also registers its Plugins-page
  // configuration entry, keyed by the bundle package name and backed by the
  // Host entry `claude-code`.
  const { configForms, form, requested } = makeClientConfigForms()
  const full = mountClientPlugin(exports, { jobs, connection, configForms })
  assert.deepEqual(full.injected, ['conversation.view', 'plugins.bundle.config'])
  assert.deepEqual(requested, ['claude-code'])
  assert.equal(full.registered.length, 2)
  const configEntry = full.registered.find((entry) => entry.options.name === 'plugins.bundle.config')
  assert.ok(configEntry)
  assert.equal(configEntry.options.key, 'dsh-claude-code')
  assert.equal(typeof configEntry.component, 'function')
  assert.equal(configEntry.options.inject().form, form)

  // The registered view paints on React 19 without any 0.3-removed hooks
  // (no useSessions / session list store; only the injected jobs client).
  const markup = renderToStaticMarkup(React.createElement(component, { sessionId: 'session-1' }))
  assert.match(markup, /ccp-root/)
  const configMarkup = renderToStaticMarkup(React.createElement(configEntry.component, { view: 'page', form }))
  assert.match(configMarkup, /data-claude-code-config/)
  assert.match(configMarkup, /ccp-config/)
})

test('client view: tab-switch remount keeps the selected job while ctx.jobs refills an empty roster', async () => {
  const { exports } = await loadClientExports()
  const services = makeClientJobsService()
  const { connection } = makeClientConnection()
  const { registered } = mountClientPlugin(exports, { jobs: services.jobs, connection })
  const View = registered[0].component

  const jobA = { id: 'claude-code-aaaaaaaaaaaaaaaa', kind: 'claude-code', label: 'job A', status: 'completed', startedAt: 1000, finishedAt: 2000 }
  const jobB = { id: 'claude-code-bbbbbbbbbbbbbbbb', kind: 'claude-code', label: 'job B', status: 'completed', startedAt: 1500, finishedAt: 3000 }
  const tabsOf = (renderer) => renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'tab')
  const selectedLabel = (renderer) => tabsOf(renderer).find((node) => node.props['aria-selected'] === true)?.props.title
  const flush = () => new Promise((resolve) => setImmediate(resolve))

  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const renderers = []
  try {
    // First mount: ctx.jobs has no rows yet (the job.list stream delivers
    // asynchronously), so the view starts on its empty state.
    let first
    await act(async () => {
      first = create(React.createElement(View, { sessionId: 'session-1' }))
      renderers.push(first)
      await flush()
    })
    assert.equal(tabsOf(first).length, 0)
    assert.equal(services.watcherCount('session-1'), 1)

    // The roster frame arrives: default selection is the newest settled job.
    await act(async () => { services.deliver('session-1', [jobA, jobB]) })
    assert.equal(selectedLabel(first), 'job B')

    // Select the older job A.
    const tabA = tabsOf(first).find((node) => node.props.title === 'job A')
    assert.ok(tabA)
    await act(async () => { tabA.props.onClick() })
    assert.equal(selectedLabel(first), 'job A')

    // Switching to another conversation view unmounts this one; the last
    // watcher release drops the session's rows from the client roster model.
    await act(async () => {
      first.unmount()
      await flush()
    })
    renderers.splice(renderers.indexOf(first), 1)
    assert.equal(services.watcherCount('session-1'), 0)

    // Switching back remounts with an empty roster until the fresh job.list
    // frame arrives. The cached pick must survive that empty first render
    // instead of being reset to the default (job B).
    let second
    await act(async () => {
      second = create(React.createElement(View, { sessionId: 'session-1' }))
      renderers.push(second)
      await flush()
    })
    assert.equal(tabsOf(second).length, 0)
    await act(async () => { services.deliver('session-1', [jobA, jobB]) })
    assert.equal(selectedLabel(second), 'job A', 'remount must restore the cached selection')

    await act(async () => {
      second.unmount()
      await flush()
    })
    renderers.splice(renderers.indexOf(second), 1)
  } finally {
    // Unmount survivors so the usage poll interval never keeps Node alive
    // after an assertion failure.
    await act(async () => {
      for (const renderer of renderers) {
        try { renderer.unmount() } catch { /* already unmounted */ }
      }
      await flush()
    })
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  }
})

test('client config form: Plugins page input saves and clears pathToClaudeCodeExecutable', async () => {
  const { exports } = await loadClientExports()
  const { jobs } = makeClientJobsService()
  const { connection } = makeClientConnection()
  const { configForms, form, calls } = makeClientConfigForms()
  const { registered } = mountClientPlugin(exports, { jobs, connection, configForms })
  const entry = registered.find((candidate) => candidate.options.name === 'plugins.bundle.config')
  assert.ok(entry)
  const { form: injectedForm } = entry.options.inject()
  assert.equal(injectedForm, form)
  const Config = entry.component

  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  let renderer
  let rejected
  try {
    await act(async () => {
      renderer = create(React.createElement(Config, { view: 'page', form: injectedForm }))
    })
    const input = () => renderer.root.findByType('input')
    const button = (action) => renderer.root.find((node) => node.type === 'button' && node.props['data-claude-code-action'] === action)
    const state = () => renderer.root.find((node) => node.props['data-claude-code-state'] !== undefined).props['data-claude-code-state']

    // Empty field: auto-detect, nothing to save or clear yet.
    assert.equal(input().props.value, '')
    assert.equal(state(), 'auto')
    assert.equal(button('save').props.disabled, true)
    assert.equal(button('clear').props.disabled, true)
    assert.ok(String(input().props.placeholder).length > 0)

    // Type a path and save: one `set` op at the revision that was read.
    await act(async () => { input().props.onChange({ currentTarget: { value: 'C:/Tools/claude.exe' } }) })
    assert.equal(input().props.value, 'C:/Tools/claude.exe')
    assert.equal(button('save').props.disabled, false)
    await act(async () => { button('save').props.onClick() })
    assert.deepEqual(calls[0], {
      ops: [{ op: 'set', path: ['pathToClaudeCodeExecutable'], value: 'C:/Tools/claude.exe' }],
      expectedRevision: 0,
    })
    assert.equal(input().props.value, 'C:/Tools/claude.exe')
    assert.equal(state(), 'manual')
    assert.equal(button('save').props.disabled, true)
    assert.equal(button('clear').props.disabled, false)

    // Clear: one `unset` op; the field is back to auto-detection.
    await act(async () => { button('clear').props.onClick() })
    assert.deepEqual(calls[1], {
      ops: [{ op: 'unset', path: ['pathToClaudeCodeExecutable'] }],
      expectedRevision: 1,
    })
    assert.equal(input().props.value, '')
    assert.equal(state(), 'auto')
    assert.equal(button('clear').props.disabled, true)

    // A refused write keeps the draft and reports the failure.
    const refused = makeClientConfigForms({ reject: true })
    await act(async () => {
      rejected = create(React.createElement(Config, { view: 'page', form: refused.form }))
    })
    const refusedInput = rejected.root.findByType('input')
    await act(async () => { refusedInput.props.onChange({ currentTarget: { value: 'D:/bad/claude.exe' } }) })
    const refusedSave = rejected.root.find((node) => node.type === 'button' && node.props['data-claude-code-action'] === 'save')
    await act(async () => { refusedSave.props.onClick() })
    assert.equal(refused.calls.length, 1)
    assert.equal(rejected.root.findByType('input').props.value, 'D:/bad/claude.exe')
    assert.equal(rejected.root.find((node) => node.props['data-claude-code-state'] !== undefined).props['data-claude-code-state'], 'auto')
    const errors = rejected.root.findAll((node) => node.type === 'p' && String(node.props.className ?? '').includes('ccp-configError'))
    assert.equal(errors.length, 1)
  } finally {
    await act(async () => {
      for (const instance of [renderer, rejected]) {
        try { instance?.unmount() } catch { /* already unmounted */ }
      }
    })
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  }
})

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
let failures = 0
for (const { name, fn } of tests) {
  try {
    await fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    failures += 1
    console.error(`not ok - ${name}`)
    console.error(error)
  }
}
if (failures > 0) {
  console.error(`test-runtime: ${failures} of ${tests.length} tests failed`)
  process.exitCode = 1
} else {
  console.log(`test-runtime: all ${tests.length} tests passed`)
}
