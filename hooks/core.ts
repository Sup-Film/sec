export type EnvLine =
  | { kind: 'pair'; name: string; value: string; written: string; raw: string }
  | { kind: 'commented'; name: string; value: string; written: string; raw: string }
  | { kind: 'other'; raw: string }

// afterName: a weak value, hidden only where its name stands right before it.
export type Secret = { name: string; value: string; afterName?: true }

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
  ['jwt', 'eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}'],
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

const WEAK_MIN = 4

// The last word of a name says what its value is: API_KEY holds a key, API_KEY_HEADER a header name.
const namesSecret = (name: string): boolean => SENSITIVE_TOKEN.test(name.toUpperCase().split(/[_.-]/).pop() ?? '')

// A value too plain to hide everywhere that still sits under a secret-sounding name.
export const isWeakSecret = (name: string, value: string): boolean =>
  namesSecret(name) && value.length >= WEAK_MIN && !/^\d+$/.test(value) && !LABEL_IN_VALUE.test(value)

const ASCII = /^[\x20-\x7e]+$/
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const base64Of = (bytes: readonly number[]): string => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    for (let j = 0; j < 4; j++) out += B64[(n >> (18 - 6 * j)) & 63]
  }
  return out
}

const MIN_ENCODED = 12

// The forms a value takes when a command encodes it: hex, and base64 at each
// of the three byte offsets it can start at inside a longer text, keeping only
// the characters the value alone decides.
export const encodedForms = (value: string): string[] => {
  if (value.length < MIN_ENCODED || !ASCII.test(value)) return []
  const bytes = [...value].map(c => c.charCodeAt(0))
  const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join('')
  const forms = [hex, hex.toUpperCase(), encodeURIComponent(value)]
  for (let k = 0; k < 3; k++) {
    const encoded = base64Of([...new Array<number>(k).fill(0), ...bytes])
    const from = Math.ceil((8 * k) / 6)
    const to = Math.floor((8 * (k + bytes.length)) / 6)
    const middle = encoded.slice(from, to)
    forms.push(middle, middle.replace(/\+/g, '-').replace(/\//g, '_'))
  }
  return [...new Set(forms)].filter(form => form !== value && form.length >= MIN_ENCODED)
}

export const secretsOf = (lines: readonly EnvLine[]): Secret[] => {
  const byValue = new Map<string, Secret>()
  const add = (secret: Secret): void => {
    if (!byValue.has(secret.value)) byValue.set(secret.value, secret)
  }
  for (const l of lines) {
    if (l.kind === 'other' || l.value === '' || l.value.startsWith('[sec:')) continue
    if (!isSecret(l.name, l.value)) {
      if (isWeakSecret(l.name, l.value)) add({ name: l.name, value: l.value, afterName: true })
      continue
    }
    const forms = formsOf(l)
    for (const form of forms.length > 0 ? forms : [l.value]) {
      add({ name: l.name, value: form })
      for (const encoded of encodedForms(form)) add({ name: l.name, value: encoded })
    }
    const password = URL_HEAD.exec(l.value)?.[1]?.split(':').slice(1).join(':')
    if (password && isMaskable(password)) add({ name: l.name + '.password', value: password })
  }
  return [...byValue.values()]
}

const LABEL_IN_VALUE = /\[sec:|\{\{sec:/

const lastValues = (text: string): Map<string, { value: string; raw: string }> => {
  const last = new Map<string, { value: string; raw: string }>()
  for (const l of parseEnv(text)) if (l.kind === 'pair') last.set(l.name, { value: l.value, raw: l.raw })
  return last
}

// What templates put where a key goes: your-api-key-here, REPLACE_ME, <token>, sk-xxxxxx.
const PLACEHOLDER = /\byour[_-]|[_-]here$|replace[_-]?me|change[_-]?me|^<.*>$|(^|[_-])x{4,}$|\*{4,}|placeholder|^example|dummy|:(password|pass|secret)@/i

// 2: a key by its value, or a secret under a name that ends in KEY, TOKEN and the like.
// 1: a plain password under such a name. 0: nothing worth keeping.
const strength = (name: string, value: string): number => {
  if (value === '' || LABEL_IN_VALUE.test(value) || PLACEHOLDER.test(value)) return 0
  if (isSecret('', value) || (namesSecret(name) && isSecret(name, value))) return 2
  return isWeakSecret(name, value) ? 1 : 0
}

// The names whose secret a change took out of an env file. A value that moved
// to another name or into a comment is kept, and so is a name that now holds
// another value as strong as the old one. A name that is gone, empty, a label
// or a template placeholder lost its value.
export const lostSecrets = (before: string, after: string): string[] => {
  if (before === after) return []
  const now = lastValues(after)
  const values = new Set(parseEnv(after).flatMap(l => (l.kind === 'other' ? [] : [l.value])))
  const lost: string[] = []
  for (const [name, { value }] of lastValues(before)) {
    const was = strength(name, value)
    if (was === 0 || values.has(value)) continue
    if (strength(name, now.get(name)?.value ?? '') >= was) continue
    lost.push(name)
  }
  return lost
}

// The env file as it is now, with the line of each lost name taken back from
// before: in place of the name's current line, or added at the end.
export const putBack = (after: string, before: string, names: readonly string[]): string => {
  const old = lastValues(before)
  const lines = parseEnv(after)
  const eol = (after || before).includes('\r\n') ? '\r\n' : '\n'
  const fit = (raw: string): string => raw.split('\n').map(stripCr).join(eol)
  const added: string[] = []
  for (const name of names) {
    const raw = old.get(name)?.raw
    if (raw === undefined) continue
    let at = -1
    lines.forEach((l, i) => {
      if (l.kind === 'pair' && l.name === name) at = i
    })
    const line = lines[at]
    if (line) lines[at] = { ...line, raw: fit(raw) + (line.raw.endsWith('\r') ? '\r' : '') }
    else added.push(fit(raw))
  }
  const text = serialize(lines)
  if (added.length === 0) return text
  const head = text === '' || text.endsWith('\n') ? text : text + eol
  return head + added.join(eol) + eol
}

export const pendingLabel = (id: string): string => '{{sec:' + id + '}}'

const PENDING_NAME = 'pending.'

export const pendingSecret = (p: Pending): Secret => ({ name: PENDING_NAME + p.id, value: p.value })

export const labelOf = (name: string): string =>
  name.startsWith(PENDING_NAME) ? pendingLabel(name.slice(PENDING_NAME.length)) : '[sec:' + name + ']'

export const maskText = (text: string, secrets: readonly Secret[]): string => {
  let out = text
  for (const s of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (!s.afterName && s.value !== '' && out.includes(s.value)) out = out.split(s.value).join(labelOf(s.name))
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

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const hideAfterName = (text: string, secrets: readonly Secret[]): string => {
  let out = text
  for (const s of secrets) {
    if (!s.afterName || !out.includes(s.value)) continue
    const at = new RegExp('(\\b' + escape(s.name) + '["\']?\\s*[=:]\\s*["\']?)' + escape(s.value) + '(?![A-Za-z0-9_])', 'g')
    out = out.replace(at, (_, head: string) => head + labelOf(s.name))
  }
  return out
}

const ENCODED_LINE = /^[A-Za-z0-9+/=_-]{16,}$/

// base64 -w and xxd -p wrap their output: a secret split across lines is
// found in the block joined, and the block then comes back as one line.
export const hideWrapped = (text: string, secrets: readonly Secret[]): string => {
  const lines = text.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; ) {
    let end = i
    while (end < lines.length && ENCODED_LINE.test(stripCr(lines[end] ?? ''))) end++
    if (end > i && end < lines.length && /^[A-Za-z0-9+/=_-]+$/.test(stripCr(lines[end] ?? ''))) end++
    if (end - i < 2) {
      out.push(lines[i] ?? '')
      i++
      continue
    }
    const block = lines.slice(i, end)
    const joined = block.map(stripCr).join('')
    const masked = maskText(joined, secrets)
    out.push(...(masked === joined ? block : [masked]))
    i = end
  }
  return out.join('\n')
}

export const hideSecrets = (text: string, secrets: readonly Secret[]): string =>
  hideDumpedSecrets(hideShapes(hideAfterName(hideWrapped(maskText(text, secrets), secrets), secrets)))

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

// Pending labels outside sec set --from, the one place that takes them.
export const pendingLabelsIn = (strings: readonly string[]): string[] => [
  ...new Set(
    strings.flatMap(
      text => text.replace(/--from\s+["']?\{\{sec:k[a-z0-9]+\}\}/g, '').match(/\{\{sec:k[a-z0-9]+\}\}/g) ?? [],
    ),
  ),
]

// The names a command changes through sec set, unset or gen.
export const secNamesIn = (text: string): Set<string> =>
  new Set([...text.matchAll(/\bsec(?:\.cmd)?\s+(?:set|unset|gen)\s+([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1] ?? ''))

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

const TOKEN = /(?<![A-Za-z0-9_+\/=-])[A-Za-z0-9_+\/=-]{24,256}(?![A-Za-z0-9_+\/=-])/g
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/
// An id with a lowercase type prefix, as Stripe (pi_, cus_) and API request ids (req_, msg_) are.
const PREFIXED_ID = /^[a-z]{2,6}_/
const AWS_SECRET = /^(?=.*[A-Z])(?=.*[a-z])(?=.*[+/])[A-Za-z0-9+/]{40}$/

const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0

// A name built from words, as a file or branch name is: two or more of its
// parts are plain lowercase words.
const isWordy = (token: string): boolean => token.split(/[-_.]/).filter(part => /^[a-z]{2,}\d*$/.test(part)).length >= 2

// A token with no known format that still reads as a generated key: digits
// and letters mixed through it, and no long run of lowercase as a word has.
export const looksLikeKey = (token: string): boolean =>
  AWS_SECRET.test(token) ||
  (count(token, /\d/g) >= 3 &&
    count(token, /[A-Za-z]/g) >= 6 &&
    new Set(token).size >= 12 &&
    !/^[0-9a-f-]+$/i.test(token) &&
    !UUID.test(token) &&
    !ULID.test(token) &&
    !PREFIXED_ID.test(token) &&
    !isWordy(token) &&
    !/\d{4}-\d{2}-\d{2}/.test(token) &&
    !/[a-z]{9}/.test(token) &&
    !/^sha\d+-/.test(token) &&
    !/^(iVBORw0KGgo|R0lGOD|UklGR)/.test(token) &&
    !token.includes('/'))

const ASSIGNED = /\b([A-Za-z_][A-Za-z0-9_]*)["']?\s*[=:]\s*["']?([^\s"'$(){}[\]<>,;]{6,})/g
// A dotted name such as process.env.KEY or config.apiKey: code, not a value.
const CODE_PATH = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/
const PASSWORD_NAME = /PASS|PWD/i

// A value written after a name whose last word marks a secret, as in API_KEY=
// or password:, that reads as a credential rather than as a word or a number.
const isAssignedSecret = (name: string, value: string): boolean => {
  const words = name.split(/_|(?<=[a-z])(?=[A-Z])/)
  if (!isSensitiveName(words[words.length - 1] ?? '') || words.length === 1 && /^(key|token)$/i.test(name)) return false
  if (value.startsWith('[sec:') || value.startsWith('{{sec:') || CODE_PATH.test(value)) return false
  if (PASSWORD_NAME.test(name)) return /[\d\W_]/.test(value) || value.length >= 12
  return looksLikeKey(value) || (hasLetterAndDigit(value) && value.length >= 8 && !PREFIXED_ID.test(value) && !value.split(/[-_.]/).some(part => /^[a-z]{3,}$/.test(part)))
}

export const findPromptSecrets = (text: string): string[] => {
  const found = new Set(findShapes(text))
  const shaped = [...found]
  for (const m of text.matchAll(TOKEN)) {
    if (looksLikeKey(m[0]) && !shaped.some(key => key.includes(m[0]))) found.add(m[0])
  }
  for (const [, name = '', value = ''] of text.matchAll(ASSIGNED)) if (isAssignedSecret(name, value)) found.add(value)
  return [...found].sort((a, b) => b.length - a.length)
}

export const swapPrompt = (
  text: string,
  known: readonly Secret[],
  stamp: string,
): { text: string; pending: Pending[] } => {
  let out = hideAfterName(maskText(text, known), known)
  const pending = findPromptSecrets(out).map((value, i) => ({ id: 'k' + stamp + i, value }))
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
