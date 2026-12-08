import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  createMasker,
  findPromptSecrets,
  encodedForms,
  lostSecrets,
  pendingLabelsIn,
  putBack,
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

const label = (name: string): string => '[sec:' + name + ']'

test('a secret a command encodes is still hidden, inside a longer encoded text too', () => {
  const file = 'API_TOKEN=' + GITHUB + '\n'
  const secrets = secretsOf(parseEnv(file))
  const b64 = (text: string): string => Buffer.from(text).toString('base64')
  const printed = [
    b64(GITHUB),
    b64('T=' + GITHUB),
    b64('AB=' + GITHUB + '\n'),
    b64(GITHUB).replace(/\+/g, '-').replace(/\//g, '_'),
    Buffer.from(GITHUB).toString('hex'),
    Buffer.from(GITHUB).toString('hex').toUpperCase(),
  ]
  for (const text of printed) {
    const out = hideSecrets('out: ' + text, secrets)
    assert.equal(out.includes(label('API_TOKEN')), true, text.slice(0, 12))
    assert.equal(out.length < text.length, true)
  }
})

test('a weak password is hidden where its name stands before it and nowhere else', () => {
  const secrets = secretsOf(parseEnv('DB_PASSWORD=postgres\nPORT=3000\n'))
  const hidden = label('DB_PASSWORD')
  assert.equal(
    hideSecrets('DB_PASSWORD=postgres\n"DB_PASSWORD": "postgres"\nconnect to postgres on 3000', secrets),
    'DB_PASSWORD=' + hidden + '\n"DB_PASSWORD": "' + hidden + '"\nconnect to postgres on 3000',
  )
  const m = createMasker(secrets)
  assert.equal(m.push('postgres is up\n') + m.end(), 'postgres is up\n')
})

test('a key with no known format is taken out of a prompt', () => {
  const keys = [
    'Xk9mQ2pLw4ZtR7vN3bH8cJ5dF1gK6sTq',
    'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ]
  for (const key of keys) assert.deepEqual(findPromptSecrets('use ' + key + ' please'), [key], key.slice(0, 8))
  assert.deepEqual(findPromptSecrets('set DB_PASSWORD=Summer2024 and PORT=3000'), ['Summer2024'])
  assert.deepEqual(findPromptSecrets('the api_key: "hunter2x" is old'), ['hunter2x'])
})

test('ordinary prompt text keeps every word', () => {
  const texts = [
    'commit 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00 broke the build',
    'request 550e8400-e29b-41d4-a716-446655440000 failed',
    'open src/components/Button2/index.test.tsx and fix it',
    'rename useState2ForComponentRender to something shorter',
    'deploy version2024release01candidate today',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY is read in lib/supabase.ts',
    'the password: string field and token: undefined case',
    'sha512-AbC123dEf456GhI789jKl012MnO345pQr678StU901vWx234Yz in package-lock',
    'set API_KEY=$OPENAI_KEY in the shell, or API_KEY=process.env.KEY',
  ]
  for (const text of texts) assert.deepEqual(findPromptSecrets(text), [], text)
})

test('lostSecrets names each secret a change took out of an env file', () => {
  const before = 'PORT=3000\nAPI_TOKEN=' + GITHUB + '\nDB_PASSWORD=postgres\n'
  assert.deepEqual(lostSecrets(before, before), [])
  assert.deepEqual(lostSecrets(before, 'PORT=4000\nAPI_TOKEN=' + GITHUB + '\nDB_PASSWORD=postgres\nDEBUG=1\n'), [])
  assert.deepEqual(lostSecrets(before, 'PORT=3000\nAPI_TOKEN=' + OPENAI + '\nDB_PASSWORD=other-pass\n'), [])
  assert.deepEqual(lostSecrets(before, 'PORT=4000\n'), ['API_TOKEN', 'DB_PASSWORD'])
  assert.deepEqual(lostSecrets(before, ''), ['API_TOKEN', 'DB_PASSWORD'])
  assert.deepEqual(lostSecrets(before, 'API_TOKEN=' + label('API_TOKEN') + '\nDB_PASSWORD=\n'), ['API_TOKEN', 'DB_PASSWORD'])
})

test('lostSecrets keeps moved, commented, repeated and plain values, and catches placeholders', () => {
  const env = 'PORT=3000\nAPI_TOKEN=' + GITHUB + '\n'
  const dup = env + 'API_TOKEN=\nOTHER_KEY=' + label('OTHER_KEY') + '\n'
  assert.deepEqual(lostSecrets(dup, dup.replace('3000', '4000')), [])
  assert.deepEqual(lostSecrets(env, 'PORT=3000\n# API_TOKEN=' + GITHUB + '\n'), [])
  assert.deepEqual(lostSecrets(env, 'PORT=3000\nGITHUB_TOKEN=' + GITHUB + '\n'), [])
  assert.deepEqual(lostSecrets('TOKEN_TTL=3600\nPASSWORD_MIN_LENGTH=12\n', ''), [])
  assert.deepEqual(lostSecrets(env, 'PORT=3000\nAPI_TOKEN=changeme\n'), ['API_TOKEN'])
})

test('putBack returns only the lost lines and keeps the rest of the change', () => {
  const env = 'PORT=3000\nAPI_TOKEN=' + GITHUB + '\n'
  assert.equal(putBack('PORT=4000\nNEW=1\n', env, ['API_TOKEN']), 'PORT=4000\nNEW=1\nAPI_TOKEN=' + GITHUB + '\n')
  assert.equal(putBack('PORT=4000\nAPI_TOKEN=' + label('API_TOKEN') + '\n', env, ['API_TOKEN']), 'PORT=4000\nAPI_TOKEN=' + GITHUB + '\n')
})

test('a secret in base64 output wrapped across lines is hidden', () => {
  const env = 'PORT=3000\nNODE_ENV=production\nAPI_TOKEN=' + GITHUB + '\n'
  const wrapped = (Buffer.from(env).toString('base64').match(/.{1,76}/g) ?? []).join('\n') + '\n'
  const out = hideSecrets(wrapped, secretsOf(parseEnv(env)))
  assert.equal(encodedForms(GITHUB).some(form => out.replace(/\n/g, '').includes(form)), false)
  assert.ok(out.includes(label('API_TOKEN')))
})

test('ids, column names and counts in a prompt are not taken for keys', () => {
  for (const text of [
    'add a primary key: user_id to orders and index user_id',
    'sort key: created_at',
    'the partition key: tenant42x',
    'the cache_key: v2_user_42 collides',
    'icon data iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'set MAX_TOKEN_COUNT=128000',
    'the hotkey: Ctrl+Shift+P opens it',
    'job 01ARZ3NDEKTSV4RRFFQ69G5FAV failed',
    'payment pi_3MtwBwLkdIwHu7ix28a3tqPa is stuck',
    'request req_011CAbcDef9GhIjk2LmNop timed out',
    'open 2024-12-08_report_v2_final-ABC.pdf',
  ]) assert.equal(swapPrompt(text, [], 'zzz').text, text, text)
})

test('lostSecrets catches a template copied over real keys and leaves plain settings', () => {
  const real = 'OPENAI_API_KEY=' + OPENAI + '\nGITHUB_TOKEN=' + GITHUB + '\nDATABASE_URL=postgres://app:' + 'Pq7wZx2Lm9Kv' + '@db:5432/app\n'
  const template = 'OPENAI_API_KEY=your-openai-api-key\nGITHUB_TOKEN=your_github_token_here\nDATABASE_URL=postgres://user:password@localhost:5432/app\n'
  assert.deepEqual(lostSecrets(real, template), ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'DATABASE_URL'])
  const plain = 'TOKEN_URL=https://auth.example.com/oauth/token\nSECRET_KEY_PATH=./keys/dev.pem\nAPI_KEY_HEADER=X-Api-Key\nJWT_SECRET_ALGORITHM=HS256\n'
  assert.deepEqual(lostSecrets(plain, ''), [])
  assert.deepEqual(lostSecrets('SECRET_KEY_BASE=' + RANDOM_40 + '\n', ''), ['SECRET_KEY_BASE'])
  assert.deepEqual(lostSecrets('OPENAI_API_KEY=' + OPENAI + '\n', 'OPENAI_API_KEY=sk-xxxxxxxx\n'), ['OPENAI_API_KEY'])
  const pem = '"-----BEGIN ' + 'PRIVATE KEY-----\nMIIEv' + 'Q'.repeat(30) + 'x'.repeat(12) + '\n-----END ' + 'PRIVATE KEY-----"'
  assert.deepEqual(lostSecrets('A=1\nPRIVATE_KEY=' + pem + '\nB=2\n', 'A=1\nB=2\n'), ['PRIVATE_KEY'])
})

test('putBack writes lost lines with the line endings of the file', () => {
  const env = 'PORT=3000\r\nAPI_TOKEN=' + GITHUB + '\r\n'
  assert.equal(putBack('PORT=4000\r\nDEBUG=1\r\n', env, ['API_TOKEN']), 'PORT=4000\r\nDEBUG=1\r\nAPI_TOKEN=' + GITHUB + '\r\n')
  assert.equal(putBack('PORT=4000\nAPI_TOKEN=\n', env, ['API_TOKEN']), 'PORT=4000\nAPI_TOKEN=' + GITHUB + '\n')
})

test('a key of any length in wrapped base64 or hex output is hidden', () => {
  const wrap = (text: string, width: number): string => (text.match(new RegExp('.{1,' + width + '}', 'g')) ?? []).join('\n') + '\n'
  for (let length = 20; length <= 90; length++) {
    const key = 'Ab3xY9kL2mN4pQ7rS1tU5vW8zC6dE0fG'.repeat(3).slice(0, length)
    const secrets = secretsOf(parseEnv('API_TOKEN=' + key + '\n'))
    const printed = Buffer.from(key + '\n')
    for (const out of [wrap(printed.toString('base64'), 76), wrap(printed.toString('base64'), 64), wrap(printed.toString('hex'), 60)]) {
      const hidden = hideSecrets(out, secrets).replace(/\n/g, '')
      assert.equal(encodedForms(key).some(form => hidden.includes(form)), false, 'length ' + length)
    }
  }
})

test('a pending label is allowed only where sec set --from takes it', () => {
  assert.deepEqual(pendingLabelsIn(['sec set A --from {{sec:k1abc0}}']), [])
  assert.deepEqual(pendingLabelsIn(['sec set A --from {{sec:k1abc0}} && echo k={{sec:k1abc0}} >> conf.ts']), ['{{sec:k1abc0}}'])
})
