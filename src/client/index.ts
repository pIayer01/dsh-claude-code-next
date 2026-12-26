/**
 * Client half of dsh-claude-code: contributes a third `conversation.view` tab
 * ("Claude Code") next to Chat and Trajectory. Selecting it swaps the whole
 * conversation body for the delegation monitor panel.
 *
 * The registration is wrapped in `slots.inject` because a bare `register` would
 * throw when this bundle loads before ui-conversation declares the slot. A new
 * entry id sits alongside the built-in tabs (reusing an id would replace one).
 * `conversation.view` is a list slot: DSH 0.3 sorts its entries by priority
 * then `order` (built-ins: chat 0, trajectory 10), so `order: 100` places this
 * tab after the built-in tabs.
 */
import { createApi } from './api.js'
import { createClaudeCodeView } from './ClaudeCodeView.js'
import { PluginConfig, CONFIG_ENTRY_ID } from './PluginConfig.js'
import { installStyles } from './styles.js'
import { t } from './locales.js'
import type { Context } from './types.js'

/**
 * Services required before the panel can register: the slot registry and
 * connection (0.3 client runtime), plus the client job-roster service
 * (`ctx.jobs`, installed by @deepseek-ai/dsh-api-job-controller/client),
 * which replaced the retired `useSessions().jobsBySession` push.
 */
export const inject = ['jobs', 'slots', 'connection']

/**
 * Client plugin body.
 * @param ctx - the client cordis context (slots + connection + jobs).
 */
export function apply(ctx: Context): void {
  installStyles()
  const ClaudeCodeView = createClaudeCodeView(createApi(ctx.connection), ctx.jobs)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'claude-code',
    order: 100,
    label: () => t('view.label'),
  }, ClaudeCodeView))

  // Plugins page: the bundle's page shows the `pathToClaudeCodeExecutable`
  // input, backed by the Host entry `claude-code`'s shared settings form.
  // `configForms` comes from the settings UI, so it is injected optionally:
  // profiles without that UI keep the monitor tab and simply get no form.
  ctx.inject(['slots', 'configForms'], (scope) => {
    const configForms = scope.configForms
    if (configForms === undefined) return
    const form = configForms.get<Record<string, unknown>>(CONFIG_ENTRY_ID)
    scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
      name: 'plugins.bundle.config',
      key: 'dsh-claude-code',
      inject: () => ({ form }),
    }, PluginConfig))
  })
}
