// Offline assertions for the follow-main-model delegation default
// (user-decided policy 2026-09-16: fable→opus, opus→sonnet, sonnet→sonnet).
// Run: node scripts/test-delegate-model.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { delegateModelFor, delegateEffortFor, EFFORT_LEVELS } from '../lib/delegate-model.js'

// --- the mapping itself --------------------------------------------------------
assert.equal(delegateModelFor('fable'), 'opus', 'fable main delegates opus')
assert.equal(delegateModelFor('opus'), 'sonnet', 'opus main delegates sonnet (cost downgrade)')
assert.equal(delegateModelFor('sonnet'), 'sonnet', 'sonnet main delegates sonnet')

// Full ids resolve like their aliases.
assert.equal(delegateModelFor('claude-sonnet-4-5'), 'sonnet')
assert.equal(delegateModelFor('us.anthropic.claude-opus-4-6-v1'), 'sonnet')
assert.equal(delegateModelFor('Claude Fable 5'), 'opus', 'case-insensitive')

// Unrecognized mains fall through to the configured fallback (undefined here).
assert.equal(delegateModelFor('deepseek-v4-flash'), undefined, 'non-claude main → no dynamic default')
assert.equal(delegateModelFor('haiku'), undefined, 'haiku unspecified by the policy → configured fallback')
assert.equal(delegateModelFor(undefined), undefined)
assert.equal(delegateModelFor(''), undefined)

// --- follow-main-effort (user-decided policy 2026-09-16) -----------------------
assert.deepEqual([...EFFORT_LEVELS], ['low', 'medium', 'high', 'xhigh', 'max'],
  'effort tiers are the Claude Code CLI set, single source of truth')
for (const tier of EFFORT_LEVELS) assert.equal(delegateEffortFor(tier), tier, `${tier} passes through`)
assert.equal(delegateEffortFor('MAX'), 'max', 'case-insensitive')
assert.equal(delegateEffortFor('ultra'), undefined, 'foreign tier name → configured fallback')
assert.equal(delegateEffortFor(undefined), undefined, 'no session effort → configured fallback')
assert.equal(delegateEffortFor(''), undefined)

// --- wiring: precedence and 0.3 reads live in the built artifact -----------
const built = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
assert.match(built, /args\.model\s*\?\?\s*\(config\.followMainModel !== false \? delegateModelFor\(main\.model\) : undefined\)\s*\?\?\s*config\.model/,
  'model precedence must be: explicit arg > follow-main-model > config fallback')
assert.match(built, /args\.effort\s*\?\?\s*\(config\.followMainEffort !== false \? delegateEffortFor\(main\.reasoningEffort\) : undefined\)\s*\?\?\s*config\.effort/,
  'effort precedence must be: explicit arg > follow-main-effort > config fallback')
assert.match(built, /followMainEffort: z\.boolean\(\)/, 'followMainEffort must be a configurable switch')
assert.match(built, /args\.cwd\s*\?\?\s*config\.cwd\s*\?\?\s*sessionCwd\(ctx,\s*exec\.agent\)\s*\?\?\s*process\.cwd\(\)/,
  'cwd precedence must be: explicit arg > configured cwd > calling session cwd > process.cwd()')

// dsh 0.3: the live Agent owns the selection (`agent.model.current()`), with
// the legacy modelSelection projection and creation-time options as fallbacks.
assert.match(built, /a\.model\?\.current\?\.\(\)/,
  'main selection must prefer the 0.3 agent.model.current() API')
assert.match(built, /stateOf\(a\.session, ['"]modelSelection['"]\)/,
  'legacy modelSelection projection read must remain as a fallback')
assert.match(built, /state\?\.pending \?\? state\?\.lastUsed/,
  'pending selection (about to apply) must win over lastUsed')

// dsh 0.3: workingDirectory owns the current directory (Host moves update it);
// the Session header `cwd` is only the creation-time project, and the retired
// 0.1.x `session.meta` / `agent.options.cwd` shapes stay as fallbacks.
assert.match(built, /\.get\?\.\(['"]workingDirectory['"]\)/,
  'session cwd must read the workingDirectory service lazily')
assert.match(built, /session\?\.header\?\.cwd \?\?\s*session\?\.meta\?\.cwd \?\? a\?\.options\?\.cwd/,
  'header cwd (with legacy meta/options fallbacks) must remain for hosts without workingDirectory')

// REGRESSION (0.4.0 → 0.4.1): this cordis has NO optional-inject form. Any
// name in `inject` blocks activation until the service exists, and the
// `{required, optional}` object form is read as literal service names
// "required"/"optional" — the fiber deadlocks ("waiting for services:
// required, optional") and the whole plugin tree fails to load.
const injectDecl = built.match(/export const inject = ([^;\n]+)/)?.[1] ?? ''
assert.match(injectDecl, /^\[/, 'inject must be the plain array form (no object form on this cordis)')
assert.doesNotMatch(injectDecl, /sessionProjections|workingDirectory|jobs|required|optional/,
  'optional services must NOT be injected — a missing service would block activation forever')
assert.match(built, /\.get\?\.\(['"]sessionProjections['"]\)/,
  'sessionProjections must be read lazily via ctx.get(), which bypasses the inject requirement')
assert.match(built, /\.get\?\.\(['"]workingDirectory['"]\)/,
  'workingDirectory must be read lazily via ctx.get()')

// --- dsh 0.3 background-job seam ---------------------------------------------
// The 0.1.x seam took `owner: Agent` and a returned `readOutput()` hook that
// consumed a plugin-owned buffer, and carried `output` on JobOutcome. 0.3 takes
// the owning SessionId, gives the starter a JobHandle that owns the output ring
// (`append`), and delivers a final value through `result`.
assert.match(built, /jobs\.start\(\{[\s\S]{0,500}?kind: 'claude-code'/,
  'background jobs must register through ctx.jobs.start with kind claude-code')
assert.match(built, /owner: ownerSessionId/,
  'owner must be the owning SessionId string, not an Agent object')
assert.doesNotMatch(built, /owner: owner\b/, 'the old Agent-valued owner must be gone')
assert.match(built, /const ownerSessionId = exec\.agent\?\.id/,
  'ownerSessionId must come from exec.agent.id')
assert.match(built, /toolCall: \{ callId: exec\.callId, rootCallId: exec\.rootCallId \}/,
  'the job must record its creating tool call')
assert.match(built, /handle\.append\(text, \{ channel: 'stdout' \}\)/,
  'streaming output must be pushed to the job output ring via handle.append')
assert.doesNotMatch(built, /readOutput\s*:\s*\(\)\s*=>/,
  'a 0.3 producer returns only { cancel, done }; readOutput is no longer a JobHooks member')
assert.match(built, /\.\.\.\(outcome\.streamedText \? \{\} : \{ result: outcome\.output \}\)/,
  'final text is delivered as JobOutcome.result only when nothing was streamed')
assert.doesNotMatch(built, /return \{ status: 'completed', detail: `\$\{cost\}[^}]*\}, output: outcome\.output \}/,
  'JobOutcome no longer carries the 0.1.x output field')

console.log('test-delegate-model: all assertions passed')
