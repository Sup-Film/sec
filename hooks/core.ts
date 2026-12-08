export type EnvLine =
  | { kind: 'pair'; name: string; value: string; written: string; raw: string }
  | { kind: 'commented'; name: string; value: string; written: string; raw: string }
  | { kind: 'other'; raw: string }

export type Secret = { name: string; value: string }

export type Pending = { id: string; value: string }

const PAIR = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(?:\s*=\s*|:\s+)(.*)$/
const COMMENTED = /^\s*#+\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S.*)$/

const unescapeDouble = (s: string): string =>
  s.replace(/\\([nrt"\\])/g, (_, c: string) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c))

const closingQuote = (s: string, quote: string): number => {
  for (let i = 1; i < s.length; i++) {
    if (quote === '"' && s[i] === '\\') i++
    else if (s[i] === quote) return i
  }
  return -1
}

const stripCr = (s: string): string => s.replace(/\r$/, '')

const readValue = (rest: string): { value: string; written: string } | undefined => {
  const quote = rest[0]
  if (quote !== '"' && quote !== "'") {
    const value = rest.replace(/\s+#.*$/, '').trim()
    return { value, written: value }
  }
  const end = closingQuote(rest, quote)
  if (end === -1) return undefined
  const written = rest.slice(1, end)
  return { value: quote === '"' ? unescapeDouble(written) : written, written }
}

export const parseEnv = (text: string): EnvLine[] => {
  const rawLines = text.split('\n')
  const lines: EnvLine[] = []
  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i] ?? ''
    const line = stripCr(rawLine)
    const commented = COMMENTED.exec(line)
    if (commented) {
      const [, name = '', rest = ''] = commented
      const read = readValue(rest) ?? { value: rest, written: rest }
      lines.push({ kind: 'commented', name, ...read, raw: rawLine })
      continue
    }
    const m = PAIR.exec(line)
    if (!m) {
      lines.push({ kind: 'other', raw: rawLine })
      continue
    }
    const [, , name = '', first = ''] = m
    let rest = first
    let last = i
    let read = readValue(rest)
    while (read === undefined && last + 1 < rawLines.length) {
      last++
      rest += '\n' + stripCr(rawLines[last] ?? '')
      read = readValue(rest)
    }
    if (read === undefined) {
      const value = first.replace(/\s+#.*$/, '').trim()
      lines.push({ kind: 'pair', name, value, written: value, raw: rawLine })
      continue
    }
    lines.push({ kind: 'pair', name, ...read, raw: rawLines.slice(i, last + 1).join('\n') })
    i = last
  }
  return lines
}

const serialize = (lines: readonly EnvLine[]): string => lines.map(l => l.raw).join('\n')

const formatValue = (value: string): string => {
  if (/^[A-Za-z0-9_\-./:@+,~%^=]+$/.test(value)) return value
  if (!/['\r\n]/.test(value)) return "'" + value + "'"
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r') + '"'
}

export const getEnv = (text: string, name: string): string | undefined => {
  let value: string | undefined
  for (const l of parseEnv(text)) if (l.kind === 'pair' && l.name === name) value = l.value
  return value
}

export const setEnv = (text: string, name: string, value: string): string => {
  const lines = parseEnv(text)
  const written = formatValue(value)
  const assign = name + '=' + written
  let at = -1
  lines.forEach((l, i) => {
    if (l.kind === 'pair' && l.name === name) at = i
  })
  if (at === -1) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const head = text === '' || text.endsWith('\n') ? text : text + eol
    return head + assign + eol
  }
  const old = lines[at]?.raw ?? ''
  lines[at] = {
    kind: 'pair',
    name,
    value,
    written,
    raw: (/^\s*export\s+/.test(old) ? 'export ' : '') + assign + (old.endsWith('\r') ? '\r' : ''),
  }
  return serialize(lines)
}

export const unsetEnv = (text: string, name: string): { text: string; removed: number } => {
  const lines = parseEnv(text)
  const kept = lines.filter(l => !(l.kind === 'pair' && l.name === name))
  return { text: serialize(kept), removed: lines.length - kept.length }
}

const BOUNDARY = '(?<![A-Za-z0-9_-])'

const SHAPES: readonly (readonly [string, string])[] = [
  ['anthropic-key', 'sk-ant-[A-Za-z0-9_-]{20,}'],
  ['openai-project-key', 'sk-proj-[A-Za-z0-9_-]{20,}'],
  ['sk-key', 'sk-(?=[A-Za-z0-9_-]*\\d)[A-Za-z0-9_-]{32,}'],
  ['github-token', 'gh[pousr]_[A-Za-z0-9]{36,}'],
  ['github-pat', 'github_pat_[A-Za-z0-9_]{40,}'],
  ['gitlab-token', 'glpat-[A-Za-z0-9_-]{20,}'],
  ['aws-access-key-id', 'A[KS]IA[0-9A-Z]{16}'],
  ['google-api-key', 'AIza[0-9A-Za-z_-]{35}'],
  ['slack-token', 'xox[abprs]-[0-9A-Za-z-]{20,}'],
  ['stripe-key', '[sr]k_(?:live|test)_[A-Za-z0-9]{20,}'],
  ['stripe-webhook-secret', 'whsec_[A-Za-z0-9+/=]{24,}'],
  ['huggingface-token', 'hf_[A-Za-z0-9]{30,}'],
  ['npm-token', 'npm_[A-Za-z0-9]{36,}'],
  ['xai-key', 'xai-[A-Za-z0-9]{40,}'],
  ['groq-key', 'gsk_[A-Za-z0-9]{40,}'],
  ['private-key', '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----'],
]

export const shapeOf = (value: string): string | undefined =>
  SHAPES.find(([, body]) => new RegExp('^(?:' + body + ')$').test(value))?.[0]

export const findShapes = (text: string): string[] => {
  const found = new Set<string>()
  for (const [, body] of SHAPES) {
    for (const m of text.matchAll(new RegExp(BOUNDARY + '(?:' + body + ')', 'g'))) found.add(m[0])
  }
  return [...found].sort((a, b) => b.length - a.length)
}

const SENSITIVE_TOKEN =
  /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|SIGNATURE)$|^(PASS|PWD|PRIVATE|SALT|DSN|WEBHOOK)$/

export const isSensitiveName = (name: string): boolean =>
  name.toUpperCase().split(/[_.-]/).some(token => SENSITIVE_TOKEN.test(token))

const URL_HEAD = /^[a-z][a-z0-9+.-]*:\/\/(?:([^/?#@\s]*)@)?/i

const hasLetterAndDigit = (s: string): boolean => /[A-Za-z]/.test(s) && /\d/.test(s)

const isMaskable = (value: string): boolean =>
  value.length >= 8 && !/^\d+$/.test(value) && !(value.length < 16 && /^[a-z]+\d*$/.test(value))

const looksLikePath = (value: string): boolean => /^(~|\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(value)

const looksRandom = (value: string): boolean =>
  value.length >= 24 && /^[A-Za-z0-9+/_=.-]+$/.test(value) && hasLetterAndDigit(value) && new Set(value).size >= 12

export const isSecret = (name: string, value: string): boolean => {
  if (shapeOf(value)) return true
  if (!isMaskable(value)) return false
  const url = URL_HEAD.exec(value)
  if (url) {
    if (url[1] !== undefined || /WEBHOOK/i.test(name)) return true
    return (value.slice(url[0].length).match(/[A-Za-z0-9_-]{20,}/g) ?? []).some(hasLetterAndDigit)
  }
  if (looksLikePath(value)) return false
  return isSensitiveName(name) || looksRandom(value)
}

const MIN_PIECE = 8

const formsOf = (line: { value: string; written: string }): string[] => {
  const pieces = [line.value, line.written].flatMap(text =>
    /\n|\\n/.test(text) ? text.split(/\r?\n|\\r\\n|\\n/).map(piece => piece.trim()) : [text],
  )
  return pieces.filter(piece => piece.length >= MIN_PIECE && !/^-----(BEGIN|END) /.test(piece))
}

export const secretsOf = (lines: readonly EnvLine[]): Secret[] => {
  const byValue = new Map<string, Secret>()
  const add = (name: string, value: string): void => {
    if (!byValue.has(value)) byValue.set(value, { name, value })
  }
  for (const l of lines) {
    if (l.kind === 'other' || !isSecret(l.name, l.value)) continue
    const forms = formsOf(l)
    for (const form of forms.length > 0 ? forms : [l.value]) add(l.name, form)
    const password = URL_HEAD.exec(l.value)?.[1]?.split(':').slice(1).join(':')
    if (password && isMaskable(password)) add(l.name + '.password', password)
  }
  return [...byValue.values()]
}

export const pendingLabel = (id: string): string => '{{sec:' + id + '}}'

const PENDING_NAME = 'pending.'

export const pendingSecret = (p: Pending): Secret => ({ name: PENDING_NAME + p.id, value: p.value })

export const labelOf = (name: string): string =>
  name.startsWith(PENDING_NAME) ? pendingLabel(name.slice(PENDING_NAME.length)) : '[sec:' + name + ']'

export const maskText = (text: string, secrets: readonly Secret[]): string => {
  let out = text
  for (const s of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (s.value !== '' && out.includes(s.value)) out = out.split(s.value).join(labelOf(s.name))
  }
  return out
}

export const hideShapes = (text: string): string => {
  let out = text
  for (const key of findShapes(text)) out = out.split(key).join('[sec:unnamed-' + shapeOf(key) + ']')
  return out
}

const DUMP_LINE = /^(\s*(?:\d+[\t|:→]\s?)?(?:export\s+|set\s+|#+\s*)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(["']?)([^"'\s]+)\4(\s*)$/

const isDumpedSecret = (name: string, value: string): boolean =>
  looksRandom(value) && isSecret(name, value) && (isSensitiveName(name) || !/^[0-9a-f-]+$/i.test(value))

export const hideDumpedSecrets = (text: string): string =>
  text
    .split('\n')
    .map(line => {
      const [, lead = '', name = '', equals = '', quote = '', value = '', tail = ''] = DUMP_LINE.exec(stripCr(line)) ?? []
      if (value === '' || value.startsWith('[sec:') || !isDumpedSecret(name, value)) return line
      return lead + name + equals + quote + labelOf(name) + quote + tail + (line.endsWith('\r') ? '\r' : '')
    })
    .join('\n')

export const hideSecrets = (text: string, secrets: readonly Secret[]): string =>
  hideDumpedSecrets(hideShapes(maskText(text, secrets)))

export const mapStrings = <T>(value: T, change: (text: string) => string): T => {
  if (typeof value === 'string') return change(value) as T
  if (Array.isArray(value)) {
    const out = value.map(x => mapStrings(x, change))
    return (out.some((x, i) => x !== value[i]) ? out : value) as T
  }
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>
    const entries = Object.entries(src).map(([k, x]) => [k, mapStrings(x, change)] as const)
    return (entries.some(([k, x]) => x !== src[k]) ? Object.fromEntries(entries) : value) as T
  }
  return value
}

export const maskDeep = <T>(value: T, secrets: readonly Secret[]): T => mapStrings(value, text => maskText(text, secrets))

export const stringsIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringsIn)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringsIn)
  return []
}

export const labelsIn = (strings: readonly string[]): string[] => [
  ...new Set(strings.flatMap(text => text.match(/\[sec:[A-Za-z_][A-Za-z0-9_.-]*\]/g) ?? [])),
]

const REDIRECT = /(?<![>=-])>(?![>&])\s*["']?([^\s"'|;&<>()]+)/g
const FILE_WRITER = /\b(?:tee|Set-Content|Out-File)\b([^|;&\n]*)/gi

export const overwrittenEnvFiles = (command: string): string[] => {
  const redirected = [...command.matchAll(REDIRECT)].map(m => m[1] ?? '')
  const written = [...command.matchAll(FILE_WRITER)]
    .filter(m => !/(^|\s)(-a|--append|-Append)\b/i.test(m[1] ?? ''))
    .flatMap(m => envPathsIn(m[1] ?? ''))
  return [...new Set([...redirected, ...written])].filter(isSecretFile)
}

export const createMasker = (secrets: readonly Secret[]): { push: (chunk: string) => string; end: () => string } => {
  const hold = Math.max(0, ...secrets.map(s => s.value.length - 1))
  let raw = ''
  const cutOutsideSecrets = (): number => {
    let cut = Math.max(0, raw.length - hold)
    for (let moved = true; moved; ) {
      moved = false
      for (const { value } of secrets) {
        if (value === '') continue
        const at = raw.indexOf(value, Math.max(0, cut - value.length + 1))
        if (at !== -1 && at < cut) {
          cut = at
          moved = true
        }
      }
    }
    return cut
  }
  return {
    push: chunk => {
      raw += chunk
      const cut = cutOutsideSecrets()
      const out = maskText(raw.slice(0, cut), secrets)
      raw = raw.slice(cut)
      return out
    },
    end: () => {
      const out = maskText(raw, secrets)
      raw = ''
      return out
    },
  }
}

export const clipboardKey = (clip: string): { value: string } | { problem: string } => {
  const value = clip.trim()
  if (value === '') return { problem: 'the clipboard holds no text' }
  if (shapeOf(value) === 'private-key') return { value }
  const lines = value.split(/\r?\n/).length
  if (lines > 1 || /\s/.test(value)) {
    return { problem: 'the clipboard does not hold a single key (' + value.length + ' chars, ' + lines + ' lines)' }
  }
  return { value }
}

export const parsePendingLabel = (arg: string): string | undefined =>
  /^(?:\{\{sec:)?(k[a-z0-9]+)(?:\}\})?$/.exec(arg)?.[1]

export const swapPrompt = (
  text: string,
  known: readonly Secret[],
  stamp: string,
): { text: string; pending: Pending[] } => {
  let out = maskText(text, known)
  const pending = findShapes(out).map((value, i) => ({ id: 'k' + stamp + i, value }))
  for (const p of pending) out = out.split(p.value).join(pendingLabel(p.id))
  return { text: out, pending }
}

const NOT_SECRET_SUFFIX = /\.(example|sample|template|dist|schema|defaults)$/

export const isSecretFile = (path: string): boolean => {
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase()
  if (base === '.envrc' || base === '.env') return true
  return base.startsWith('.env.') && !NOT_SECRET_SUFFIX.test(base)
}

export const envPathsIn = (text: string): string[] =>
  [...new Set(text.match(/[^\s'"`;|&<>()=,]*\.env[A-Za-z0-9_.-]*/g) ?? [])].filter(isSecretFile)
