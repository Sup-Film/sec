import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { getEnv } from '../hooks/core.ts'
import { DB_PASSWORD, GITHUB, OPENAI } from './fakes.ts'

const BIN = fileURLToPath(new URL('../bin/sec.mjs', import.meta.url))

const made: string[] = []
process.on('exit', () => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})

type Run = { code: number | null; out: string; err: string; all: string }

const project = (): { dir: string; home: string; sec: (args: string[], input?: string) => Run; env: (file?: string) => string; stash: (id: string, value: string) => string } => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-test-'))
  made.push(dir)
  const home = path.join(dir, '.sec-home')
  return {
    dir,
    home,
    sec: (args, input) => {
      const r = spawnSync(process.execPath, [BIN, ...args], {
        cwd: dir,
        input: input ?? '',
        encoding: 'utf8',
        env: { ...process.env, SEC_HOME: home },
      })
      return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
    },
    env: (file = '.env') => fs.readFileSync(path.join(dir, file), 'utf8'),
    stash: (id, value) => {
      fs.mkdirSync(path.join(home, 'pending'), { recursive: true })
      fs.writeFileSync(path.join(home, 'pending', id), value)
      return path.join(home, 'pending', id)
    },
  }
}

const seed = (p: { dir: string }, text: string, file = '.env'): void => {
  fs.mkdirSync(path.dirname(path.join(p.dir, file)), { recursive: true })
  fs.writeFileSync(path.join(p.dir, file), text)
}

test('set --stdin stores the piped value and never prints it', () => {
  const p = project()
  const r = p.sec(['set', 'OPENAI_API_KEY', '--stdin'], OPENAI + '\n')
  assert.equal(r.code, 0)
  assert.equal(getEnv(p.env(), 'OPENAI_API_KEY'), OPENAI)
  assert.equal(r.all.includes(OPENAI), false)
  assert.match(r.out, /OPENAI_API_KEY set in \.env \(48 chars, openai-project-key\)/)
})

test('set --from moves a pending value into .env and uses the label up', () => {
  const p = project()
  const file = p.stash('kabc0', OPENAI)
  const r = p.sec(['set', 'OPENAI_API_KEY', '--from', '{{sec:kabc0}}'])
  assert.equal(r.code, 0)
  assert.equal(getEnv(p.env(), 'OPENAI_API_KEY'), OPENAI)
  assert.equal(fs.existsSync(file), false)
  assert.equal(r.all.includes(OPENAI), false)

  const again = p.sec(['set', 'OTHER_KEY', '--from', '{{sec:kabc0}}'])
  assert.equal(again.code, 1)
  assert.equal(getEnv(p.env(), 'OTHER_KEY'), undefined)
})

test('set --from takes a bare id', () => {
  const p = project()
  p.stash('kxyz1', GITHUB)
  assert.equal(p.sec(['set', 'GH_TOKEN', '--from', 'kxyz1']).code, 0)
  assert.equal(getEnv(p.env(), 'GH_TOKEN'), GITHUB)
})

test('set --from refuses a label that points outside the pending store', () => {
  const p = project()
  seed(p, 'VICTIM=' + GITHUB + '\n', 'victim')
  for (const label of ['../../victim', '{{sec:../victim}}', 'k/../../victim']) {
    const r = p.sec(['set', 'STOLEN', '--from', label])
    assert.equal(r.code, 2, label)
    assert.equal(fs.existsSync(path.join(p.dir, '.env')), false, label)
  }
})

test('set NAME=VALUE stores a plain value and keeps the rest of the file', () => {
  const p = project()
  seed(p, '# settings\nPORT=3000\nNAME=old\n')
  const r = p.sec(['set', 'NAME=new value'])
  assert.equal(r.code, 0)
  assert.match(r.out, /NAME replaced in \.env/)
  assert.equal(p.env(), "# settings\nPORT=3000\nNAME='new value'\n")
})

test('set --env writes the named file, creating its folder', () => {
  const p = project()
  assert.equal(p.sec(['set', 'A_TOKEN', '--stdin', '--env', 'apps/web/.env.local'], GITHUB).code, 0)
  assert.equal(getEnv(p.env('apps/web/.env.local'), 'A_TOKEN'), GITHUB)
  assert.equal(fs.existsSync(path.join(p.dir, '.env')), false)
})

test('set rejects a missing source, two sources and a bad name', () => {
  const p = project()
  assert.equal(p.sec(['set', 'NAME']).code, 2)
  assert.equal(p.sec(['set', 'NAME=1', '--stdin'], 'x').code, 2)
  assert.equal(p.sec(['set', '1BAD=1']).code, 2)
  assert.equal(p.sec(['set', 'has space=1']).code, 2)
  assert.equal(p.sec(['set', 'NAME', '--stdin'], '').code, 1)
  assert.equal(fs.existsSync(path.join(p.dir, '.env')), false)
})

test('show lists every name, hides secret values and shows plain ones', () => {
  const p = project()
  seed(p, '# database\nPORT=3000\nOPENAI_API_KEY=' + OPENAI + '\nDATABASE_URL=postgres://app:' + DB_PASSWORD + '@db:5432/app\n')
  const r = p.sec(['show'])
  assert.equal(r.code, 0)
  assert.equal(r.all.includes(OPENAI), false)
  assert.equal(r.all.includes(DB_PASSWORD), false)
  assert.deepEqual(r.out.trim().split('\n'), [
    '# database',
    'PORT=3000',
    'OPENAI_API_KEY=[secret, 48 chars, openai-project-key]',
    'DATABASE_URL=[secret, 39 chars]',
  ])
})

test('show fails when the file is missing', () => {
  assert.equal(project().sec(['show']).code, 1)
})

test('unset removes a name and reports a name that is not there', () => {
  const p = project()
  seed(p, 'A=1\nGONE=' + GITHUB + '\nB=2\n')
  assert.equal(p.sec(['unset', 'GONE']).code, 0)
  assert.equal(p.env(), 'A=1\nB=2\n')
  assert.equal(p.sec(['unset', 'GONE']).code, 1)
  assert.equal(p.env(), 'A=1\nB=2\n')
})

test('gen writes a fresh random value and never prints it', () => {
  const p = project()
  const r = p.sec(['gen', 'JWT_SECRET'])
  assert.equal(r.code, 0)
  const first = getEnv(p.env(), 'JWT_SECRET') ?? ''
  assert.match(first, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(r.all.includes(first), false)

  const q = project()
  q.sec(['gen', 'JWT_SECRET'])
  assert.notEqual(getEnv(q.env(), 'JWT_SECRET'), first)
})

test('gen --hex --bytes sets the length and format', () => {
  const p = project()
  assert.equal(p.sec(['gen', 'ENCRYPTION_KEY', '--hex', '--bytes', '16']).code, 0)
  assert.match(getEnv(p.env(), 'ENCRYPTION_KEY') ?? '', /^[0-9a-f]{32}$/)
  assert.equal(p.sec(['gen', 'WEAK', '--bytes', '4']).code, 2)
})

test('gen keeps an existing value unless --force is given', () => {
  const p = project()
  seed(p, 'JWT_SECRET=' + GITHUB + '\n')
  assert.equal(p.sec(['gen', 'JWT_SECRET']).code, 1)
  assert.equal(getEnv(p.env(), 'JWT_SECRET'), GITHUB)
  assert.equal(p.sec(['gen', 'JWT_SECRET', '--force']).code, 0)
  assert.notEqual(getEnv(p.env(), 'JWT_SECRET'), GITHUB)
})

test('check describes a value without printing it', () => {
  const p = project()
  seed(p, 'OPENAI_API_KEY=' + OPENAI + '\nSAME=' + OPENAI + '\nOTHER_TOKEN=' + GITHUB + '\n')
  const r = p.sec(['check', 'OPENAI_API_KEY'])
  assert.equal(r.code, 0)
  assert.equal(r.all.includes(OPENAI), false)
  assert.match(r.out, /^OPENAI_API_KEY: set, 48 chars, openai-project-key, fingerprint [0-9a-f]{8}\n$/)
  const print = (name: string): string => /fingerprint ([0-9a-f]{8})/.exec(p.sec(['check', name]).out)?.[1] ?? name
  assert.equal(print('SAME'), print('OPENAI_API_KEY'))
  assert.notEqual(print('OTHER_TOKEN'), print('OPENAI_API_KEY'))
})

test('check warns about the mistakes that break a key', () => {
  const p = project()
  seed(p, [
    'PADDED="' + GITHUB + ' "',
    "QUOTED='\"" + GITHUB + "\"'",
    'PLACEHOLDER=your-api-key-here',
    'EMPTY=',
    'FINE=' + GITHUB,
  ].join('\n') + '\n')
  assert.match(p.sec(['check', 'PADDED']).out, /warning: the value starts or ends with whitespace/)
  assert.match(p.sec(['check', 'QUOTED']).out, /warning: the value itself is wrapped in quotes/)
  assert.match(p.sec(['check', 'PLACEHOLDER']).out, /warning: the value looks like a placeholder/)
  assert.match(p.sec(['check', 'EMPTY']).out, /warning: the value is empty/)
  assert.equal(p.sec(['check', 'FINE']).out.includes('warning'), false)
})

test('check fails for a name that is not set', () => {
  const p = project()
  seed(p, 'A=1\n')
  assert.equal(p.sec(['check', 'MISSING_KEY']).code, 1)
})

test('copy --to writes the value into another file, under another name if asked', () => {
  const p = project()
  seed(p, 'OPENAI_API_KEY=' + OPENAI + '\n')
  seed(p, 'KEEP=1\n', 'other/.env')
  const r = p.sec(['copy', 'OPENAI_API_KEY', '--to', 'other/.env', '--as', 'LLM_KEY'])
  assert.equal(r.code, 0)
  assert.equal(r.all.includes(OPENAI), false)
  assert.equal(p.env('other/.env'), 'KEEP=1\nLLM_KEY=' + OPENAI + '\n')
  assert.equal(p.sec(['copy', 'OPENAI_API_KEY', '--to', 'same-name/.env']).code, 0)
  assert.equal(getEnv(p.env('same-name/.env'), 'OPENAI_API_KEY'), OPENAI)
})

test('copy fails for a missing name or a missing target', () => {
  const p = project()
  seed(p, 'A=1\n')
  assert.equal(p.sec(['copy', 'MISSING_KEY', '--to', 'x/.env']).code, 1)
  assert.equal(fs.existsSync(path.join(p.dir, 'x/.env')), false)
  assert.equal(p.sec(['copy', 'A']).code, 2)
})

const ENV = 'PORT=3000\nAPI_TOKEN=' + GITHUB + '\nDATABASE_URL=postgres://app:' + DB_PASSWORD + '@db:5432/app\n'

test('run gives the command the real value', () => {
  const p = project()
  seed(p, ENV)
  const r = p.sec(['run', '[ "$API_TOKEN" = "' + GITHUB + '" ] && echo same'])
  assert.equal(r.code, 0)
  assert.equal(r.out, 'same\n')
})

test('run hides a secret the command prints, on stdout and stderr', () => {
  const p = project()
  seed(p, ENV)
  const r = p.sec(['run', 'echo "out=$API_TOKEN"; echo "err=$API_TOKEN" >&2'])
  assert.equal(r.out, 'out=[sec:API_TOKEN]\n')
  assert.equal(r.err, 'err=[sec:API_TOKEN]\n')
  assert.equal(r.all.includes(GITHUB), false)
})

test('run hides a secret that arrives in pieces', () => {
  const p = project()
  seed(p, ENV)
  const r = p.sec(['run', 'printf %s "${API_TOKEN:0:10}"; sleep 0.3; printf %s "${API_TOKEN:10}"; echo'])
  assert.equal(r.out, '[sec:API_TOKEN]\n')
})

test('run hides a password taken out of a connection URL', () => {
  const p = project()
  seed(p, ENV)
  const r = p.sec(['run', 'pw=${DATABASE_URL#*://*:}; echo "pw=${pw%%@*} url=$DATABASE_URL"'])
  assert.equal(r.out, 'pw=[sec:DATABASE_URL.password] url=[sec:DATABASE_URL]\n')
  assert.equal(r.all.includes(DB_PASSWORD), false)
})

test('run leaves plain values and ordinary output alone', () => {
  const p = project()
  seed(p, ENV)
  assert.equal(p.sec(['run', 'echo "port=$PORT"']).out, 'port=3000\n')
})

test('run returns the exit code of the command', () => {
  const p = project()
  seed(p, ENV)
  assert.equal(p.sec(['run', 'exit 7']).code, 7)
  assert.equal(p.sec(['run', 'true']).code, 0)
})

test('run passes stdin through and joins unquoted words', () => {
  const p = project()
  seed(p, ENV)
  assert.equal(p.sec(['run', 'cat'], 'piped in\n').out, 'piped in\n')
  assert.equal(p.sec(['run', 'echo', 'two', 'words']).out, 'two words\n')
})

test('run loads each --env file, the later one winning', () => {
  const p = project()
  seed(p, 'WHO=base\nBASE_TOKEN=' + GITHUB + '\n', 'base.env')
  seed(p, 'WHO=local\n', 'local.env')
  const r = p.sec(['run', '--env', 'base.env', '--env', 'local.env', 'echo "$WHO $BASE_TOKEN"'])
  assert.equal(r.out, 'local [sec:BASE_TOKEN]\n')
})

test('run without any .env still runs the command', () => {
  assert.equal(project().sec(['run', 'echo plain']).out, 'plain\n')
})

test('run refuses a named env file that is missing and does not run the command', () => {
  const p = project()
  const r = p.sec(['run', '--env', 'nope.env', 'touch ran.txt'])
  assert.equal(r.code, 1)
  assert.equal(fs.existsSync(path.join(p.dir, 'ran.txt')), false)
})

test('an unknown command or option is a usage error', () => {
  const p = project()
  assert.equal(p.sec(['frobnicate']).code, 2)
  assert.equal(p.sec(['show', '--nope']).code, 2)
  assert.equal(p.sec([]).code, 0)
})

test('a pending value older than a day is deleted', () => {
  const p = project()
  const old = p.stash('kold0', GITHUB)
  const day = 24 * 60 * 60 * 1000
  fs.utimesSync(old, new Date(Date.now() - day - 60000), new Date(Date.now() - day - 60000))
  const fresh = p.stash('knew0', OPENAI)
  p.sec(['set', 'A=1'])
  assert.equal(fs.existsSync(old), false)
  assert.equal(fs.existsSync(fresh), true)
})
