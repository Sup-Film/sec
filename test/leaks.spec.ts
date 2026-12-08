import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  createMasker,
  hideDumpedSecrets,
  hideSecrets,
  hideShapes,
  isSecret,
  labelsIn,
  maskText,
  overwrittenEnvFiles,
  parseEnv,
  pendingSecret,
  secretsOf,
  swapPrompt,
} from '../hooks/core.ts'
import { GITHUB, OPENAI, fake } from './fakes.ts'

const BODY_1 = fake('MIIEvQ', 58)
const BODY_2 = fake('kq9Zx2', 58)
const RANDOM_40 = fake('wJalrXUtn', 31)
const ESCAPED_TAIL = 'dE5fG7hJ9kL1mN3pQ5'

type Case = { name: string; file: string; mustHide: string[] }

const CASES: Case[] = [
  {
    name: 'a PEM written on one line with \\n escapes',
    file: 'FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n' + BODY_1 + '\\n' + BODY_2 + '\\n-----END PRIVATE KEY-----\\n"\n',
    mustHide: [BODY_1, BODY_2],
  },
  {
    name: 'a PEM written across lines',
    file: 'TLS_KEY="-----BEGIN RSA PRIVATE KEY-----\n' + BODY_1 + '\n' + BODY_2 + '\n-----END RSA PRIVATE KEY-----"\nPORT=3000\n',
    mustHide: [BODY_1, BODY_2],
  },
  {
    name: 'a PEM written across CRLF lines',
    file: 'TLS_KEY="-----BEGIN RSA PRIVATE KEY-----\r\n' + BODY_1 + '\r\n' + BODY_2 + '\r\n-----END RSA PRIVATE KEY-----"\r\nPORT=3000\r\n',
    mustHide: [BODY_1, BODY_2],
  },
  { name: 'a value with an escaped quote', file: 'API_SECRET="Ab3\\"' + ESCAPED_TAIL + '"\n', mustHide: [ESCAPED_TAIL] },
  { name: 'a key that is commented out', file: '# OPENAI_API_KEY=' + OPENAI + '\n#OLD_TOKEN="' + GITHUB + '"\n', mustHide: [OPENAI, GITHUB] },
  { name: 'a password that is commented out', file: '# DB_PASSWORD=Winter2023x\n', mustHide: ['Winter2023x'] },
  { name: 'a name written with a colon', file: 'TOKEN: ' + RANDOM_40 + '\n', mustHide: [RANDOM_40] },
  { name: 'a password a person chose', file: 'DB_PASSWORD=Summer2024\nPASSPHRASE=correct horse battery staple\n', mustHide: ['Summer2024', 'correct horse battery staple'] },
  { name: 'a key under a name that says nothing', file: 'THING=' + GITHUB + '\n', mustHide: [GITHUB] },
]

const asReadShows = (text: string): string =>
  text.split('\n').map((line, i) => String(i + 1).padStart(6) + '\t' + line).join('\n')

test('the text of an env file shows no secret once masked, as cat prints it and as Read shows it', () => {
  for (const c of CASES) {
    const secrets = secretsOf(parseEnv(c.file))
    for (const view of [c.file, asReadShows(c.file)]) {
      const masked = hideSecrets(view, secrets)
      for (const secret of c.mustHide) assert.equal(masked.includes(secret), false, c.name)
    }
  }
})

test('masking an env file keeps its plain settings readable', () => {
  const file = 'PORT=3000\nNODE_ENV=development\nAPI_TOKEN=' + GITHUB + '\n'
  assert.equal(hideSecrets(file, secretsOf(parseEnv(file))), 'PORT=3000\nNODE_ENV=development\nAPI_TOKEN=[sec:API_TOKEN]\n')
})

test('a person-chosen password counts as a secret and a stock one does not', () => {
  assert.equal(isSecret('DB_PASSWORD', 'Summer2024'), true)
  assert.equal(isSecret('PASSPHRASE', 'correct horse battery staple'), true)
  assert.equal(isSecret('DB_PASSWORD', 'postgres'), false)
  assert.equal(isSecret('ADMIN_PASSWORD', 'changeme'), false)
})

test('hideShapes hides each known key format wherever it appears', () => {
  const keys = [
    OPENAI,
    GITHUB,
    fake('sk-svcacct-', 48),
    fake('sk-admin-', 48),
    fake('sk-or-v1-', 60),
    fake('sk-ant-api03-', 60),
    fake('glpat-', 24),
    fake('hf_', 34),
    fake('whsec_', 32),
    fake('npm_', 36),
    fake('xai-', 48),
    fake('gsk_', 48),
    fake('sk_live_', 24),
    'AKIA' + 'ABCD1234EFGH5678',
  ]
  for (const key of keys) {
    const out = hideShapes('//registry.example.com/:_authToken=' + key + '\nnext line')
    assert.equal(out.includes(key), false, key.slice(0, 10))
    assert.match(out, /\[sec:unnamed-[a-z-]+\]/)
  }
})

test('hideShapes leaves ordinary text alone', () => {
  const texts = [
    'sk-this-is-a-long-kebab-case-identifier-name',
    'class="task-list-item-checkbox-wrapper-container-outer"',
    'npm_config_user_agent and hf_hub_download are names',
    'commit 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00',
  ]
  for (const text of texts) assert.equal(hideShapes(text), text)
})

test('hideDumpedSecrets hides random values in NAME=value output and keeps the rest', () => {
  const dump = [
    'PATH=/usr/local/bin:/usr/bin',
    'HOME=/home/dev',
    'AWS_SECRET_ACCESS_KEY=' + RANDOM_40,
    'export SESSION_SECRET="' + RANDOM_40 + '"',
    "SECRET_KEY = '" + RANDOM_40 + "'",
    '    12\tJWT_SECRET=' + RANDOM_40,
    'TOKEN = get_token()',
    'API_KEY=os.environ["API_KEY"]',
    'PORT=3000',
    'const apiKey = loadKey()',
    'GIT_BRANCH=feature/add-login-page',
  ].join('\n')
  assert.equal(
    hideDumpedSecrets(dump),
    [
      'PATH=/usr/local/bin:/usr/bin',
      'HOME=/home/dev',
      'AWS_SECRET_ACCESS_KEY=[sec:AWS_SECRET_ACCESS_KEY]',
      'export SESSION_SECRET="[sec:SESSION_SECRET]"',
      "SECRET_KEY = '[sec:SECRET_KEY]'",
      '    12\tJWT_SECRET=[sec:JWT_SECRET]',
      'TOKEN = get_token()',
      'API_KEY=os.environ["API_KEY"]',
      'PORT=3000',
      'const apiKey = loadKey()',
      'GIT_BRANCH=feature/add-login-page',
    ].join('\n'),
  )
})

test('hiding twice changes nothing more', () => {
  const file = 'API_TOKEN=' + GITHUB + '\nJWT_SECRET=' + RANDOM_40 + '\n'
  const once = hideSecrets(file, [])
  assert.equal(hideSecrets(once, []), once)
})

test('a key pasted again before it is stored gets the label that sec set accepts', () => {
  const r = swapPrompt('use ' + OPENAI, [pendingSecret({ id: 'kabc0', value: OPENAI })], 'zzz')
  assert.deepEqual(r, { text: 'use {{sec:kabc0}}', pending: [] })
})

test('labelsIn lists each label once, wherever it is written', () => {
  assert.deepEqual(
    labelsIn(['curl -H "Authorization: Bearer [sec:API_TOKEN]" https://x', 'pw=[sec:DATABASE_URL.password] [sec:API_TOKEN]']),
    ['[sec:API_TOKEN]', '[sec:DATABASE_URL.password]'],
  )
  assert.deepEqual(labelsIn(['{"openai":"[sec:unnamed-openai-project-key]"}']), ['[sec:unnamed-openai-project-key]'])
  assert.deepEqual(labelsIn(['sec set OPENAI_API_KEY --from {{sec:kabc0}}', 'see [sec:...]', 'echo hello', '']), [])
})

test('overwrittenEnvFiles names the env files a command would replace', () => {
  const replaced: [string, string[]][] = [
    ['echo PORT=1 > .env', ['.env']],
    ['cat <<EOF >apps/web/.env.local\nA=1\nEOF', ['apps/web/.env.local']],
    ['printf x | tee .env.production', ['.env.production']],
    ['Set-Content -Path .env -Value "A=1"', ['.env']],
    ['"A=1" | Out-File ".env"', ['.env']],
  ]
  for (const [command, files] of replaced) assert.deepEqual(overwrittenEnvFiles(command), files, command)
  const kept = [
    'echo PORT=1 >> .env',
    'printf x | tee -a .env',
    '"A=1" | Out-File .env -Append',
    'cat .env > /dev/null',
    'cp .env.example .env.example.bak; echo a > .env.example',
    'node run.js 2>&1',
    "files.map(f => '.env')",
    'sec run "curl https://example.com"',
  ]
  for (const command of kept) assert.deepEqual(overwrittenEnvFiles(command), [], command)
})

test('hideDumpedSecrets keeps hashes and ids under plain names and hides them under secret names', () => {
  const sha = '9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00'
  const uuid = '550e8400-e29b-41d4-a716-446655440000'
  assert.equal(hideDumpedSecrets('GITHUB_SHA=' + sha + '\nREQUEST_ID=' + uuid), 'GITHUB_SHA=' + sha + '\nREQUEST_ID=' + uuid)
  assert.equal(hideDumpedSecrets('SESSION_SECRET=' + sha), 'SESSION_SECRET=[sec:SESSION_SECRET]')
})

test('a long secret in the env file does not hold back short log lines', () => {
  const file = 'TLS_KEY="-----BEGIN PRIVATE KEY-----\n' + [BODY_1, BODY_2, BODY_1, BODY_2, BODY_1, BODY_2].join('\n') + '\n-----END PRIVATE KEY-----"\n'
  const m = createMasker(secretsOf(parseEnv(file)))
  const early = m.push('server started on port 3000\n' + 'waiting for requests... '.repeat(6))
  assert.equal(early.startsWith('server started on port 3000\n'), true)
})

test('maskText output of a multi-line secret holds none of its lines', () => {
  const file = 'TLS_KEY="-----BEGIN PRIVATE KEY-----\n' + BODY_1 + '\n' + BODY_2 + '\n-----END PRIVATE KEY-----"\n'
  const printed = '-----BEGIN PRIVATE KEY-----\n' + BODY_1 + '\n' + BODY_2 + '\n-----END PRIVATE KEY-----\n'
  const out = maskText(printed, secretsOf(parseEnv(file)))
  assert.equal(out.includes(BODY_1) || out.includes(BODY_2), false)
})

const BIN = fileURLToPath(new URL('../bin/sec.mjs', import.meta.url))

const secIn = (file: string, args: string[]): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-leak-'))
  fs.writeFileSync(path.join(dir, '.env'), file)
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, SEC_HOME: path.join(dir, 'home') } })
  fs.rmSync(dir, { recursive: true, force: true })
  return r.stdout + r.stderr
}

test('sec show prints no secret for any of the env file layouts', () => {
  for (const c of CASES) {
    const out = secIn(c.file, ['show'])
    for (const secret of c.mustHide) assert.equal(out.includes(secret), false, c.name)
  }
})

test('sec show hides a stock password by its name and still lists the name', () => {
  const out = secIn('ADMIN_PASSWORD=changeme\nPORT=3000\n', ['show'])
  assert.equal(out, 'ADMIN_PASSWORD=[secret, 8 chars]\nPORT=3000\n')
})

test('sec run hides every line of a multi-line secret the command prints', () => {
  const file = 'TLS_KEY="-----BEGIN PRIVATE KEY-----\n' + BODY_1 + '\n' + BODY_2 + '\n-----END PRIVATE KEY-----"\n'
  const out = secIn(file, ['run', 'echo "$TLS_KEY"'])
  assert.equal(out.includes(BODY_1) || out.includes(BODY_2), false)
  assert.match(out, /\[sec:TLS_KEY\]/)
})
