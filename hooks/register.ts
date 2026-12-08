import type { Hook, Register } from 'claude-code'
import {
  envPathsIn,
  findPromptSecrets,
  hideSecrets,
  isSecretFile,
  labelOf,
  labelsIn,
  lostSecrets,
  mapStrings,
  overwrittenEnvFiles,
  parseEnv,
  pendingLabelsIn,
  pendingLabel,
  pendingSecret,
  putBack,
  secNamesIn,
  secretsOf,
  stringsIn,
  swapPrompt,
} from './core'
import type { Secret } from './core'

type Api = Parameters<Hook<'prompt.submit'>>[0]

const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', 'venv', 'coverage', '__pycache__'])
const MAX_DIRS = 200
const MAX_DEPTH = 2
const FILES_TTL_MS = 120000
const VALUES_TTL_MS = 10000
const WRITES_TEXT = new Set(['Write', 'Edit', 'NotebookEdit', 'Bash', 'PowerShell', 'REPL'])
const RUNS_COMMANDS = new Set(['Bash', 'PowerShell', 'REPL'])
const READS_ONLY = new Set(['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite', 'Agent', 'Task'])

const PROMPT_NOTE =
  'sec replaced each secret value in the user message before you saw it. ' +
  'A {{sec:ID}} label is a value waiting to be stored: run sec set NAME --from {{sec:ID}} to put it in ./.env ' +
  '(add --env FILE for another file). A [sec:NAME] label is a value an env file already holds under that name. ' +
  "Use a stored value by name, as in sec run 'curl -H \"Authorization: Bearer $NAME\" https://example.com'. " +
  'Never ask the user to send a value again.'

const RESULT_NOTE =
  'sec hid secret values in this result. A [sec:NAME] label stands for a value you cannot see. ' +
  "If NAME is in an env file, use it by name, as in sec run 'COMMAND using $NAME'. " +
  'To keep a value that a command prints, pipe it: COMMAND | sec set NAME --stdin. Run sec help for the rest.'

const PENDING_REFUSAL =
  ' is a label for a value waiting to be stored. Store it with sec set NAME --from LABEL, then use NAME.'

const LABEL_REFUSAL =
  ' is a label that stands for a hidden value. It is not the value, so writing or running it would break things. ' +
  "Use the value by name, as in sec run 'COMMAND using $NAME'. Change a value in an env file with " +
  'sec set NAME=VALUE or sec set NAME --from LABEL, and remove one with sec unset NAME. ' +
  'In another file, edit only text that holds no label.'

const WRITE_REFUSAL =
  ' holds secrets that you can only see as labels, so writing the whole file would destroy them. ' +
  'Change one name with sec set NAME=VALUE, remove one with sec unset NAME, ' +
  'use Edit on a line that holds no [sec:...] label, or add a line with >>.'

const RESTORE_NOTE =
  ' because this call removed or replaced secret values that only that file held. ' +
  'Remove a name with sec unset NAME, change one with sec set NAME=VALUE, rename one with ' +
  'sec copy OLD --to FILE --as NEW then sec unset OLD, and add a line with >>.'

let files: { at: number; cwd: string; paths: string[] } | undefined
let values: { at: number; secrets: Secret[] } | undefined
const named = new Set<string>()
const shown = new Set<string>()

const absolute = (cwd: string, path: string): string => (/^([A-Za-z]:[\\/]|\/)/.test(path) ? path : cwd + '/' + path)

const secHome = async ($: Api): Promise<string> =>
  (await $.env.get('SEC_HOME')) ?? ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '') + '/.sec'

const discover = async ($: Api, cwd: string): Promise<string[]> => {
  const found: string[] = []
  let level = [cwd]
  let budget = MAX_DIRS
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0 && budget > 0; depth++) {
    const dirs = level.slice(0, budget)
    budget -= dirs.length
    const listed = await Promise.all(dirs.map(dir => $.fs.list(dir).catch(() => [])))
    level = []
    listed.forEach((entries, i) => {
      for (const entry of entries) {
        const path = dirs[i] + '/' + entry.name
        if (entry.kind === 'file' && isSecretFile(entry.name)) found.push(path)
        else if (entry.kind === 'dir' && !entry.name.startsWith('.') && !SKIPPED_DIRS.has(entry.name)) level.push(path)
      }
    })
  }
  return found
}

const readSecrets = async ($: Api, paths: readonly string[]): Promise<Secret[]> => {
  const texts = await Promise.all(paths.map(path => $.fs.read(path).catch(() => '')))
  const pendingDir = (await secHome($)) + '/pending'
  const waiting = await $.fs.list(pendingDir).catch(() => [])
  const pending = await Promise.all(
    waiting.map(async entry =>
      pendingSecret({ id: entry.name, value: await $.fs.read(pendingDir + '/' + entry.name).catch(() => '') }),
    ),
  )
  return [...secretsOf(texts.flatMap(parseEnv)), ...pending.filter(p => p.value !== '')]
}

const loadSecrets = async ($: Api, hints: readonly string[]): Promise<Secret[]> => {
  const now = await $.clock.now()
  const cwd = await $.session.cwd()
  if (!files || files.cwd !== cwd || now - files.at > FILES_TTL_MS) {
    files = { at: now, cwd, paths: await discover($, cwd) }
    values = undefined
  }
  for (const path of hints.flatMap(envPathsIn)) named.add(absolute(cwd, path))
  if (!values || now - values.at > VALUES_TTL_MS || hints.some(hint => hint.includes('.env'))) {
    values = { at: now, secrets: await readSecrets($, [...new Set([...files.paths, ...named])]) }
  }
  return values.secrets
}

// The env files that hold secrets now, with their text, so a call that takes
// a secret out of one can be undone.
const envTexts = async ($: Api, hints: readonly string[]): Promise<[string, string][]> => {
  await loadSecrets($, hints)
  const paths = [...new Set([...(files?.paths ?? []), ...named])]
  const texts = await Promise.all(paths.map(path => $.fs.read(path).catch(() => '')))
  return paths.flatMap((path, i): [string, string][] => {
    const text = texts[i] ?? ''
    return secretsOf(parseEnv(text)).length > 0 ? [[path, text]] : []
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const isWindows = (await $.env.get('OS')) === 'Windows_NT'
    const bin = $.plugin.root + (isWindows ? '\\bin' : '/bin')
    const separator = isWindows ? ';' : ':'
    const path = (await $.env.get('PATH')) ?? ''
    if (!path.split(separator).includes(bin)) await $.env.set('PATH', bin + separator + path)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const known = await loadSecrets($, [])
    const swapped = swapPrompt(e.text, known, (await $.clock.now()).toString(36))
    if (swapped.text === e.text) return next(e)
    if (e.command) {
      return { drop: 'sec: this command line holds a secret value. Remove the value and send it again.' }
    }
    const pendingDir = (await secHome($)) + '/pending/'
    for (const p of swapped.pending) await $.fs.write(pendingDir + p.id, p.value)
    values = undefined
    for (const label of labelsIn([swapped.text])) if (!e.text.includes(label)) shown.add(label)
    const labels = swapped.pending.map(p => pendingLabel(p.id))
    $.ui.toast('sec: hid a secret value in your message' + (labels.length > 0 ? ' as ' + labels.join(', ') : ''))
    return next({ ...e, text: swapped.text, context: [...(e.context ?? []), PROMPT_NOTE] })
  }).catch(($, e, next) => {
    if (next.called || findPromptSecrets(e.text).length === 0) return next(e)
    return { drop: 'sec failed while a key was in the message, so the message was not sent.' }
  })

  on('tool.call', async ($, e, next) => {
    const input = stringsIn(e)
    const written = WRITES_TEXT.has(e.tool) ? labelsIn(input) : []
    if (written.length > 0) {
      const stored = new Set((await loadSecrets($, input)).map(s => labelOf(s.name)))
      const label = written.find(l => shown.has(l) || stored.has(l))
      if (label) return { deny: 'sec: ' + label + LABEL_REFUSAL }
    }
    const pending = WRITES_TEXT.has(e.tool) ? pendingLabelsIn(input) : []
    if (pending[0]) return { deny: 'sec: ' + pending[0] + PENDING_REFUSAL }
    const replaced =
      e.tool === 'Write' ? [e.file_path] : RUNS_COMMANDS.has(e.tool) ? overwrittenEnvFiles(input.join('\n')) : []
    for (const path of replaced.filter(isSecretFile)) {
      const current = await $.fs.read(absolute(await $.session.cwd(), path)).catch(() => '')
      if (secretsOf(parseEnv(current)).length > 0) return { deny: 'sec: ' + path + WRITE_REFUSAL }
    }
    const guarded = READS_ONLY.has(e.tool) ? [] : await envTexts($, input)
    const changedBySec = secNamesIn(input.join('\n'))
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    if (ran.isReadOnly !== true) {
      files = undefined
      values = undefined
    }
    const restored: string[] = []
    for (const [path, text] of guarded) {
      const now = await $.fs.read(path).catch(() => '')
      const lost = lostSecrets(text, now).filter(name => !changedBySec.has(name))
      if (lost.length === 0) continue
      await $.fs.write(path, now ? putBack(now, text, lost) : text)
      restored.push(path + ' (' + lost.join(', ') + ')')
    }
    const secrets = await loadSecrets($, input)
    const notes = restored.length > 0 ? ['sec put back ' + restored.join('; ') + RESTORE_NOTE] : []
    const remember = (seen: unknown, sent: unknown): void => {
      const before = labelsIn(stringsIn(seen))
      for (const label of labelsIn(stringsIn(sent))) if (!before.includes(label)) shown.add(label)
    }
    if (ran.isError) {
      // A hook cannot answer with an error result of its own, so an error that
      // shows a secret reaches the model as a refusal holding the hidden text.
      const said = ran.text ?? (typeof ran.result === 'string' ? ran.result : '')
      const hidden = hideSecrets(said, secrets)
      if (hidden === said && notes.length === 0) return ran
      remember(said, hidden)
      return { deny: [e.tool + ' ran and failed:', hidden, ...(hidden === said ? [] : [RESULT_NOTE]), ...notes].join('\n\n') }
    }
    const result = mapStrings(ran.result, text => hideSecrets(text, secrets))
    if (result === ran.result && notes.length === 0) return ran
    remember(ran.result, result)
    return { result, context: [...(ran.context ?? []), ...(result === ran.result ? [] : [RESULT_NOTE]), ...notes] }
  }).catch(($, e, next) =>
    next.called
      ? { deny: 'sec failed while checking this result for secret values, so the result was withheld. The call itself ran.' }
      : { deny: 'sec failed before this call ran, so the call was refused. Try it again.' },
  )
}
