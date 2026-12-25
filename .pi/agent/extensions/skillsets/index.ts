import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  type SessionEntry,
  type SessionStartEvent,
  SettingsManager,
  type Skill,
} from '@earendil-works/pi-coding-agent'
import type {AutocompleteProvider, KeyId} from '@earendil-works/pi-tui'
import {SkillsetManager} from './src/manager.ts'
import {isEnabled} from './src/patterns.ts'
import {
  describeSkill,
  expandSkillCommand,
  loadVariation,
  resolveSkills,
} from './src/resolve.ts'
import {
  emptyState,
  parseState,
  type SessionSkillset,
  SessionSkillsets,
  type SessionState,
} from './src/session.ts'
import {SkillsetStore} from './src/store.ts'
import {VariationEditor} from './src/variation-editor.ts'

const ENTRY_TYPE = 'skillset'
const DEFAULT_SHORTCUTS = ['alt+s', 'ctrl+shift+s']
const CARRIED_STATES = Symbol.for('pi-skillsets.carried-states')

type Carrier = {[CARRIED_STATES]?: Map<string, SessionState>}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function savedState(entries: SessionEntry[]): SessionState | undefined {
  for (const entry of entries.toReversed()) {
    if (entry.type === 'custom' && entry.customType === ENTRY_TYPE) {
      return parseState(entry.data)
    }
  }
  return undefined
}

function carriedStates(): Map<string, SessionState> {
  const carrier = globalThis as Carrier
  return (carrier[CARRIED_STATES] ??= new Map())
}

function takeCarriedState(sessionFile = ''): SessionState | undefined {
  const states = carriedStates()
  const state = states.get(sessionFile)
  states.delete(sessionFile)
  return state
}

export default function skillsetsExtension(pi: ExtensionAPI): void {
  const store = new SkillsetStore(join(getAgentDir(), 'skillsets'))
  const skillsets = new SessionSkillsets(store, state => {
    pi.appendEntry(ENTRY_TYPE, state)
    isRecorded = true
  })
  let isRecorded = false
  let lastWarning: string | undefined

  function report(
    ctx: ExtensionContext,
    message: string,
    type: 'info' | 'warning' | 'error',
  ): void {
    if (ctx.hasUI) ctx.ui.notify(message, type)
    else if (type !== 'info') console.error(message)
  }

  function warnOnce(ctx: ExtensionContext, message: string): void {
    if (message === lastWarning) return
    lastWarning = message
    report(ctx, message, 'warning')
  }

  function installedSkills(): Skill[] {
    return pi
      .getCommands()
      .filter(command => command.source === 'skill')
      .map(command => {
        const filePath = command.sourceInfo.path
        const skill: Skill = {
          name: command.name.slice('skill:'.length),
          description: command.description ?? '',
          filePath,
          baseDir: dirname(filePath),
          sourceInfo: command.sourceInfo,
          disableModelInvocation: false,
        }
        try {
          return describeSkill(skill, readFileSync(filePath, 'utf8'))
        } catch {
          return skill
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  function activeSkillset(): SessionSkillset | undefined {
    return skillsets.active ? skillsets.get(skillsets.active) : undefined
  }

  function updateStatus(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return
    const skillset = activeSkillset()
    if (!skillset) {
      ctx.ui.setStatus(ENTRY_TYPE, undefined)
      return
    }
    const count = installedSkills().filter(skill =>
      isEnabled(skillset.skills, skill.name),
    ).length
    const edited = skillset.status === 'saved' ? '' : '*'
    const label = `${skillset.name}${edited} (${count} ${count === 1 ? 'skill' : 'skills'})`
    ctx.ui.setStatus(ENTRY_TYPE, ctx.ui.theme.fg('dim', label))
  }

  function restore(ctx: ExtensionContext, state: SessionState): void {
    try {
      skillsets.restore(state)
    } catch (error) {
      skillsets.restore(emptyState())
      warnOnce(
        ctx,
        `Can't use skillset ${state.name}, so every skill is on: ${errorMessage(error)}`,
      )
    }
  }

  function chooseStartingSkillset(
    ctx: ExtensionContext,
    {reason, previousSessionFile}: SessionStartEvent,
  ): void {
    const saved = savedState(ctx.sessionManager.getBranch())
    const carried = takeCarriedState(
      reason === 'reload'
        ? ctx.sessionManager.getSessionFile()
        : previousSessionFile,
    )
    const inherited =
      reason === 'reload'
        ? (carried ?? saved)
        : (saved ?? (reason === 'resume' ? undefined : carried))
    isRecorded = saved !== undefined && Object.keys(saved.copies).length > 0
    const requested = reason === 'startup' ? pi.getFlag('skillset') : undefined
    if (typeof requested === 'string' && requested) {
      restore(ctx, inherited ?? emptyState())
      try {
        return skillsets.use(requested)
      } catch (error) {
        const message = `Can't use --skillset ${requested}: ${errorMessage(error)}`
        if (!ctx.hasUI) {
          console.error(message)
          process.exit(1)
        }
        report(ctx, message, 'error')
      }
    }
    restore(ctx, inherited ?? emptyState(store.config().default))
  }

  function registerAutocomplete(ctx: ExtensionContext): void {
    ctx.ui.addAutocompleteProvider(current => {
      const provider: AutocompleteProvider = {
        async getSuggestions(lines, line, column, options) {
          const suggestions = await current.getSuggestions(
            lines,
            line,
            column,
            options,
          )
          const skillset = activeSkillset()
          if (!suggestions || !skillset) return suggestions
          const items = suggestions.items.filter(
            ({value}) =>
              !value.startsWith('skill:') ||
              isEnabled(skillset.skills, value.slice('skill:'.length)),
          )
          return items.length > 0 ? {...suggestions, items} : null
        },
        applyCompletion: (...args) => current.applyCompletion(...args),
      }
      if (current.triggerCharacters)
        provider.triggerCharacters = current.triggerCharacters
      if (current.shouldTriggerFileCompletion) {
        provider.shouldTriggerFileCompletion =
          current.shouldTriggerFileCompletion.bind(current)
      }
      return provider
    })
  }

  async function varySkill(
    ctx: ExtensionContext,
    skillset: string,
    skill: Skill,
  ): Promise<void> {
    const existing = skillsets.get(skillset)?.variations.includes(skill.name)
      ? loadVariation(skillsets, skillset, skill)
      : undefined
    const original = existing?.original ?? readFileSync(skill.filePath, 'utf8')
    await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
      return new VariationEditor({
        tui,
        theme,
        keybindings,
        skillset,
        skill: skill.name,
        original,
        draft: existing?.draft ?? original,
        hasConflicts: existing?.status === 'conflict',
        editorCommand: SettingsManager.create(
          ctx.cwd,
          getAgentDir(),
        ).getExternalEditorCommand(),
        save: text => {
          if (text === original) skillsets.deleteVariation(skillset, skill.name)
          else
            skillsets.writeVariation(skillset, skill.name, {
              text,
              base: original,
            })
        },
        close: () => done(),
      })
    })
  }

  async function openManager(ctx: ExtensionContext): Promise<void> {
    if (ctx.mode !== 'tui') {
      report(ctx, "The skillset manager needs Pi's interactive mode", 'error')
      return
    }
    const skills = installedSkills()
    await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
      return new SkillsetManager({
        tui,
        theme,
        keybindings,
        store: skillsets,
        skills,
        activate: name => useSkillset(ctx, name),
        vary: (skillset, skill) => varySkill(ctx, skillset, skill),
        close: () => done(),
      })
    })
    updateStatus(ctx)
  }

  function useSkillset(ctx: ExtensionContext, name: string): void {
    const before = JSON.stringify(skillsets.snapshot())
    skillsets.use(name)
    lastWarning = undefined
    updateStatus(ctx)
    if (JSON.stringify(skillsets.snapshot()) === before) return
    const timing = ctx.isIdle() ? '' : ', starting with your next message'
    report(ctx, `Using skillset ${name}${timing}`, 'info')
  }

  function configuredShortcuts(): string[] {
    try {
      const shortcut = store.config().shortcut ?? DEFAULT_SHORTCUTS
      return typeof shortcut === 'string' ? [shortcut] : shortcut
    } catch {
      return DEFAULT_SHORTCUTS
    }
  }

  pi.registerFlag('skillset', {
    description: 'Start with this skillset, for example nakedsnake',
    type: 'string',
  })

  for (const shortcut of configuredShortcuts()) {
    pi.registerShortcut(shortcut as KeyId, {
      description: 'Manage skillsets',
      handler: openManager,
    })
  }

  pi.registerCommand('skillset', {
    description: 'Manage skillsets, or switch to one by name',
    getArgumentCompletions: prefix => {
      const items = skillsets
        .list()
        .filter(
          skillset =>
            skillset.name !== prefix && skillset.name.startsWith(prefix),
        )
        .map(({name, description}) => ({
          value: name,
          label: name,
          ...(description && {description}),
        }))
      return items.length > 0 ? items : null
    },
    handler: async (args, ctx) => {
      const name = args.trim()
      if (!name) return openManager(ctx)
      const skillset = skillsets.get(name)
      if (!skillset) return report(ctx, `No skillset named ${name}`, 'error')
      if (skillset.error)
        return report(ctx, `Can't use ${name}: ${skillset.error}`, 'error')
      useSkillset(ctx, name)
    },
  })

  pi.on('session_start', (event, ctx) => {
    try {
      store.seed()
      store.pruneGenerated()
      chooseStartingSkillset(ctx, event)
    } catch (error) {
      report(ctx, `Skillsets: ${errorMessage(error)}`, 'error')
    }
    if (ctx.mode === 'tui') registerAutocomplete(ctx)
    updateStatus(ctx)
  })

  pi.on('session_tree', (_event, ctx) => {
    const saved = savedState(ctx.sessionManager.getBranch())
    isRecorded = saved !== undefined
    if (saved) restore(ctx, saved)
    updateStatus(ctx)
  })

  pi.on('session_shutdown', (event, ctx) => {
    if (event.reason === 'quit' || event.reason === 'resume') return
    const sessionFile = ctx.sessionManager.getSessionFile() ?? ''
    carriedStates().set(sessionFile, skillsets.snapshot())
  })

  pi.on('before_agent_start', (event, ctx) => {
    if (!isRecorded) {
      pi.appendEntry(ENTRY_TYPE, skillsets.snapshot())
      isRecorded = true
    }
    const skillset = activeSkillset()
    if (!skillset) return
    const {skills} = event.systemPromptOptions
    const resolved = resolveSkills(
      skillsets,
      skillset,
      skills,
      (skill, error) =>
        warnOnce(
          ctx,
          `Using the original ${skill}, its variation failed: ${errorMessage(error)}`,
        ),
    )
    skills.splice(0, skills.length, ...resolved)
    updateStatus(ctx)
  })

  pi.on('input', (event, ctx) => {
    const command = /^\/skill:(\S+)\s*([\s\S]*)$/.exec(event.text)
    const skillset = command && activeSkillset()
    if (!command || !skillset) return {action: 'continue'}
    const [, name = '', args = ''] = command
    const skill = installedSkills().find(candidate => candidate.name === name)
    if (!skill) return {action: 'continue'}
    if (!isEnabled(skillset.skills, name)) {
      report(ctx, `${name} is off in ${skillset.name}`, 'warning')
      if (ctx.mode === 'tui' && event.source === 'interactive')
        ctx.ui.setEditorText(event.text)
      return {action: 'handled'}
    }
    if (!skillset.variations.includes(name)) return {action: 'continue'}
    const [resolved = skill] = resolveSkills(
      skillsets,
      skillset,
      [skill],
      (_, error) =>
        warnOnce(
          ctx,
          `Using the original ${name}, its variation failed: ${errorMessage(error)}`,
        ),
    )
    return {
      action: 'transform',
      text: expandSkillCommand(resolved, args.trim()),
    }
  })
}
