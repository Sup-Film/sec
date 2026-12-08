import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clipboardKey,
  createMasker,
  envPathsIn,
  findShapes,
  getEnv,
  isSecret,
  isSecretFile,
  maskDeep,
  maskText,
  parseEnv,
  parsePendingLabel,
  secretsOf,
  setEnv,
  shapeOf,
  swapPrompt,
  unsetEnv,
} from '../hooks/core.ts'
import { ANTHROPIC, AWS_ID, DB_PASSWORD, GITHUB, OPENAI, fake } from './fakes.ts'

test('getEnv reads the value a dotenv loader would give', () => {
  const text = [
    '# comment',
    'PLAIN=abc',
    'export EXPORTED=exported-value',
    'DOUBLE="two words\\nline2"',
    "SINGLE='keeps \\n and # as typed'",
    'COMMENTED=value # trailing comment',
    'SPACED = padded ',
    'DUP=first',
    'DUP=second',
    'EMPTY=',
  ].join('\n')
  assert.equal(getEnv(text, 'PLAIN'), 'abc')
  assert.equal(getEnv(text, 'EXPORTED'), 'exported-value')
  assert.equal(getEnv(text, 'DOUBLE'), 'two words\nline2')
  assert.equal(getEnv(text, 'SINGLE'), 'keeps \\n and # as typed')
  assert.equal(getEnv(text, 'COMMENTED'), 'value')
  assert.equal(getEnv(text, 'SPACED'), 'padded')
  assert.equal(getEnv(text, 'DUP'), 'second')
  assert.equal(getEnv(text, 'EMPTY'), '')
  assert.equal(getEnv(text, 'MISSING'), undefined)
})

test('a quoted value may span lines, and an unclosed quote does not swallow the file', () => {
  assert.equal(getEnv('PEM="line1\nline2"\nAFTER=1\n', 'PEM'), 'line1\nline2')
  assert.equal(getEnv('PEM="line1\nline2"\nAFTER=1\n', 'AFTER'), '1')
  assert.equal(getEnv('BROKEN="no closing quote\nAFTER=still-here\n', 'AFTER'), 'still-here')
})

test('setEnv replaces one value and leaves every other byte alone', () => {
  const before = '# keep me\nA=1\n\nTARGET=old # note\nB=2\n'
  assert.equal(setEnv(before, 'TARGET', 'new'), '# keep me\nA=1\n\nTARGET=new\nB=2\n')
})

test('setEnv appends a missing name, with or without a final newline', () => {
  assert.equal(setEnv('', 'A', '1'), 'A=1\n')
  assert.equal(setEnv('A=1\n', 'B', '2'), 'A=1\nB=2\n')
  assert.equal(setEnv('A=1', 'B', '2'), 'A=1\nB=2\n')
})

test('setEnv keeps CRLF line endings and an export prefix', () => {
  assert.equal(setEnv('A=1\r\nB=2\r\n', 'A', '9'), 'A=9\r\nB=2\r\n')
  assert.equal(setEnv('A=1\r\n', 'B', '2'), 'A=1\r\nB=2\r\n')
  assert.equal(setEnv('export A=1\n', 'A', '9'), 'export A=9\n')
})

test('any value written by setEnv reads back unchanged', () => {
  const values = [
    OPENAI,
    'two words',
    'has # hash',
    "it's quoted",
    'say "hi"',
    'back\\slash',
    'multi\nline',
    "both ' and \" and \n newline",
    ' leading and trailing ',
    'a=b=c',
    'postgres://app:' + DB_PASSWORD + '@db:5432/app?sslmode=require',
    '',
  ]
  for (const value of values) {
    const text = setEnv('BEFORE=1\nNAME=old\nAFTER=2\n', 'NAME', value)
    assert.equal(getEnv(text, 'NAME'), value)
    assert.equal(getEnv(text, 'BEFORE'), '1')
    assert.equal(getEnv(text, 'AFTER'), '2')
  }
})

test('setEnv on a duplicated name changes the one a loader reads', () => {
  const text = setEnv('DUP=first\nDUP=second\n', 'DUP', 'third')
  assert.equal(getEnv(text, 'DUP'), 'third')
})

test('unsetEnv removes every definition of the name and nothing else', () => {
  assert.deepEqual(unsetEnv('A=1\nGONE=x\n# c\nGONE=y\nB=2\n', 'GONE'), { text: 'A=1\n# c\nB=2\n', removed: 2 })
  assert.deepEqual(unsetEnv('A=1\n', 'GONE'), { text: 'A=1\n', removed: 0 })
})

const CLASSIFIED: readonly (readonly [string, string, boolean])[] = [
  ['OPENAI_API_KEY', OPENAI, true],
  ['MISNAMED', ANTHROPIC, true],
  ['AWS_ACCESS_KEY_ID', AWS_ID, true],
  ['DB_PASSWORD', DB_PASSWORD, true],
  ['DB_PASS', DB_PASSWORD, true],
  ['apiKey', 'q7Lw2ZxP9mTr', true],
  ['DATABASE_URL', 'postgres://app:' + DB_PASSWORD + '@db:5432/app', true],
  ['SENTRY_DSN', 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42', true],
  ['SLACK_WEBHOOK_URL', 'https://hooks.slack.com/services/T0123/B0123/abc123def456ghi789jkl012', true],
  ['UNNAMED_RANDOM', '9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c', true],
  ['PORT', '3000', false],
  ['NODE_ENV', 'development', false],
  ['DEBUG', 'true', false],
  ['POSTGRES_PASSWORD', 'postgres', false],
  ['ADMIN_PASSWORD', 'changeme', false],
  ['API_URL', 'https://api.example.com/v1/users', false],
  ['NEXTAUTH_URL', 'http://localhost:3000', false],
  ['KEYCLOAK_REALM', 'my-realm-name', false],
  ['SSL_KEY_PATH', '/etc/ssl/private/server.key', false],
  ['GIT_BRANCH', 'feature/add-login-page', false],
  ['APP_NAME', 'My Application Name', false],
  ['API_KEY', '', false],
]

test('isSecret separates credentials from ordinary config', () => {
  for (const [name, value, expected] of CLASSIFIED) {
    assert.equal(isSecret(name, value), expected, name + '=' + (expected ? '<secret>' : value))
  }
})

// The secrets as the file writes them, leaving out their encoded forms.
const asWritten = (file: string) => secretsOf(parseEnv(file)).filter(s => file.includes(s.value))

test('secretsOf lists a URL password as its own secret', () => {
  const file = 'PORT=3000\nDATABASE_URL=postgres://app:' + DB_PASSWORD + '@db:5432/app\n'
  assert.deepEqual(asWritten(file), [
    { name: 'DATABASE_URL', value: 'postgres://app:' + DB_PASSWORD + '@db:5432/app' },
    { name: 'DATABASE_URL.password', value: DB_PASSWORD },
  ])
})

test('secretsOf names a value once when two names share it', () => {
  assert.deepEqual(asWritten('A_TOKEN=' + GITHUB + '\nB_TOKEN=' + GITHUB + '\n'), [{ name: 'A_TOKEN', value: GITHUB }])
})

test('maskText replaces every occurrence with the name', () => {
  const secrets = [{ name: 'OPENAI_API_KEY', value: OPENAI }]
  assert.equal(
    maskText('a ' + OPENAI + ' b ' + OPENAI + ' c', secrets),
    'a [sec:OPENAI_API_KEY] b [sec:OPENAI_API_KEY] c',
  )
  assert.equal(maskText('nothing here', secrets), 'nothing here')
})

test('maskText leaves no part of a secret when one secret contains another', () => {
  const url = 'postgres://app:' + DB_PASSWORD + '@db:5432/app'
  const secrets = [
    { name: 'DATABASE_URL.password', value: DB_PASSWORD },
    { name: 'DATABASE_URL', value: url },
  ]
  assert.equal(maskText('url=' + url + ' pw=' + DB_PASSWORD, secrets), 'url=[sec:DATABASE_URL] pw=[sec:DATABASE_URL.password]')
})

test('maskDeep masks strings at any depth and keeps other values', () => {
  const secrets = [{ name: 'K', value: OPENAI }]
  const input = { stdout: 'key ' + OPENAI, code: 0, ok: true, nested: [{ text: OPENAI }, null, 7] }
  assert.deepEqual(maskDeep(input, secrets), {
    stdout: 'key [sec:K]',
    code: 0,
    ok: true,
    nested: [{ text: '[sec:K]' }, null, 7],
  })
})

test('maskDeep returns the same object when nothing matched', () => {
  const input = { stdout: 'clean', nested: [{ text: 'also clean' }] }
  assert.equal(maskDeep(input, [{ name: 'K', value: OPENAI }]), input)
})

test('createMasker output equals maskText however the stream is cut', () => {
  const url = 'postgres://app:' + DB_PASSWORD + '@db:5432/app'
  const secrets = [
    { name: 'K', value: OPENAI },
    { name: 'DB', value: url },
    { name: 'DB.password', value: DB_PASSWORD },
  ]
  const text = 'start ' + OPENAI + ' mid ' + url + ' tail ' + DB_PASSWORD + OPENAI + ' end'
  const expected = maskText(text, secrets)
  for (let cut = 0; cut <= text.length; cut++) {
    const m = createMasker(secrets)
    const out = m.push(text.slice(0, cut)) + m.push(text.slice(cut)) + m.end()
    assert.equal(out, expected, 'cut at ' + cut)
  }
  const m = createMasker(secrets)
  let out = ''
  for (const ch of text) out += m.push(ch)
  assert.equal(out + m.end(), expected)
})

test('createMasker never emits part of a secret before the rest arrives', () => {
  const m = createMasker([{ name: 'K', value: OPENAI }])
  const early = m.push('x ' + OPENAI.slice(0, OPENAI.length - 1))
  assert.equal(early.includes(OPENAI.slice(0, 12)), false)
  assert.equal(early + m.push(OPENAI.slice(-1) + ' y') + m.end(), 'x [sec:K] y')
})

test('createMasker with no secrets passes text straight through', () => {
  const m = createMasker([])
  assert.equal(m.push('abc'), 'abc')
  assert.equal(m.end(), '')
})

test('findShapes finds known key formats inside a sentence', () => {
  const stripe = fake('sk_live_', 24)
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc123\n-----END RSA PRIVATE KEY-----'
  const text = 'ใช้ key นี้ ' + OPENAI + ' กับ (' + GITHUB + ') และ ' + AWS_ID + ', ' + ANTHROPIC + ' ' + stripe + '\n' + pem
  assert.deepEqual(new Set(findShapes(text)), new Set([OPENAI, GITHUB, AWS_ID, ANTHROPIC, stripe, pem]))
})

test('findShapes ignores text that only resembles a key', () => {
  const texts = [
    'sk-proj-short',
    'the task-' + 'a'.repeat(40) + ' identifier',
    'risk-proj-' + 'a1'.repeat(20),
    'AKIA is a prefix',
    'see ghp_ tokens in the docs',
    'a normal sentence with words-and-hyphens and under_scores',
  ]
  for (const text of texts) assert.deepEqual(findShapes(text), [], text)
})

test('shapeOf names a whole value and rejects a value with extra text', () => {
  assert.equal(shapeOf(OPENAI), 'openai-project-key')
  assert.equal(shapeOf(GITHUB), 'github-token')
  assert.equal(shapeOf('prefix ' + OPENAI), undefined)
  assert.equal(shapeOf('hello'), undefined)
})

test('swapPrompt replaces an unknown key with a pending label and returns its value', () => {
  const r = swapPrompt('set this ' + OPENAI + ' as OPENAI_API_KEY', [], 'abc')
  assert.equal(r.text, 'set this {{sec:kabc0}} as OPENAI_API_KEY')
  assert.deepEqual(r.pending, [{ id: 'kabc0', value: OPENAI }])
})

test('swapPrompt names a key that an env file already holds and stashes nothing', () => {
  const r = swapPrompt('why does ' + OPENAI + ' fail?', [{ name: 'OPENAI_API_KEY', value: OPENAI }], 'abc')
  assert.equal(r.text, 'why does [sec:OPENAI_API_KEY] fail?')
  assert.deepEqual(r.pending, [])
})

test('swapPrompt gives one label to a key pasted twice and separate labels to two keys', () => {
  const r = swapPrompt(OPENAI + ' ' + GITHUB + ' ' + OPENAI, [], 's')
  assert.equal(r.pending.length, 2)
  assert.equal(r.text.includes(OPENAI) || r.text.includes(GITHUB), false)
  const [first, second] = r.pending
  const label = (id: string): string => '{{sec:' + id + '}}'
  const expected = [OPENAI, GITHUB, OPENAI]
    .map(v => label(v === first.value ? first.id : second.id))
    .join(' ')
  assert.equal(r.text, expected)
})

test('swapPrompt leaves a prompt without keys untouched', () => {
  const text = 'fix the bug in src/app.ts and run the tests'
  assert.deepEqual(swapPrompt(text, [{ name: 'K', value: OPENAI }], 's'), { text, pending: [] })
})

test('parsePendingLabel accepts a label or a bare id and rejects anything else', () => {
  assert.equal(parsePendingLabel('{{sec:kabc0}}'), 'kabc0')
  assert.equal(parsePendingLabel('kabc0'), 'kabc0')
  for (const bad of ['', '../kabc0', 'kabc0/..', 'k../x', 'abc', '{{sec:}}', 'kABC', 'k abc']) {
    assert.equal(parsePendingLabel(bad), undefined, bad)
  }
})

test('isSecretFile tells real env files from their templates', () => {
  const secret = ['.env', 'app/.env', 'C:\\proj\\.env.local', '/x/.env.production', '.env.test', '.envrc', 'a/.ENV']
  const open = ['.env.example', 'x/.env.sample', '.env.template', 'env.ts', 'README.md', '.environment', 'my.env.js', '.env.local.example']
  for (const p of secret) assert.equal(isSecretFile(p), true, p)
  for (const p of open) assert.equal(isSecretFile(p), false, p)
})

test('envPathsIn pulls secret file paths out of a shell command', () => {
  assert.deepEqual(envPathsIn('cat .env && grep KEY apps/web/.env.local | head; cp .env.example x'), ['.env', 'apps/web/.env.local'])
  assert.deepEqual(envPathsIn('echo "C:/proj/.env"'), ['C:/proj/.env'])
  assert.deepEqual(envPathsIn('npm test'), [])
})

test('clipboardKey accepts one key and refuses text that is not one', () => {
  assert.deepEqual(clipboardKey('  ' + OPENAI + '\r\n'), { value: OPENAI })
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----'
  assert.deepEqual(clipboardKey(pem + '\n'), { value: pem })
  for (const bad of ['', '   \n', 'two words', 'line one\nline two', 'please set ' + OPENAI]) {
    assert.equal('problem' in clipboardKey(bad), true, JSON.stringify(bad.slice(0, 12)))
  }
})
