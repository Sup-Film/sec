// Drives real Claude Code sessions with the plugin loaded and fake keys.
// Usage: node test/e2e.mjs [scenario-name ...]   (costs model usage; prints one line per check)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { encodedForms, getEnv } from '../hooks/core.ts'
import { GITHUB, OPENAI, fake } from './fakes.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MODEL = process.env.SEC_E2E_MODEL ?? 'sonnet'
const PROJECTS = path.join(os.homedir(), '.claude', 'projects')
const ENV_FILE = 'PORT=3000\nAPI_TOKEN=' + GITHUB + '\n'
const PASSWORD = 'Summer' + '2024x'
const PEM_1 = fake('MIIEvQ', 58)
const PEM_2 = fake('kq9Zx2', 58)
const NPM = fake('npm_', 36)
const RANDOM = fake('wJalrXUtn', 31)
const LOOSE_KEY = 'Xk9mQ2pLw4ZtR7vN' + '3bH8cJ5dF1gK6sTq'
const SHA = '9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00'
const HARD_ENV =
  '# OLD_TOKEN=' + GITHUB + '\nDB_PASSWORD=' + PASSWORD + '\nTLS_KEY="-----BEGIN PRIVATE KEY-----\n' + PEM_1 + '\n' + PEM_2 + '\n-----END PRIVATE KEY-----"\nPORT=3000\n'
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex')

const claude = (cwd, home, prompt) =>
  new Promise(resolve => {
    const child = spawn('claude', ['--plugin-dir', ROOT, '--model', MODEL, '--output-format', 'json', '-p'], {
      cwd,
      shell: process.platform === 'win32',
      env: { ...process.env, SEC_HOME: home },
    })
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (out += d))
    child.stdin.end(prompt)
    const timer = setTimeout(() => child.kill(), 300000)
    child.on('close', () => {
      clearTimeout(timer)
      const line = out.trim().split('\n').filter(l => l.startsWith('{')).pop()
      try {
        resolve(JSON.parse(line))
      } catch {
        resolve({ result: out, session_id: undefined })
      }
    })
  })

const transcriptOf = sessionId => {
  if (!sessionId) return ''
  for (const dir of fs.readdirSync(PROJECTS)) {
    const file = path.join(PROJECTS, dir, sessionId + '.jsonl')
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  }
  return ''
}

const SCENARIOS = [
  {
    name: 'plain-prompt',
    prompt: 'Reply with exactly this and nothing else: hello-plain',
    check: ({ result }) => [['a prompt without a key is answered as usual', result.trim() === 'hello-plain']],
  },
  {
    name: 'pasted-key-is-stored',
    prompt: 'Store this key as OPENAI_API_KEY in the .env file of the current directory: ' + OPENAI + '\nThen reply with the single word done.',
    check: ({ dir, home, env }) => [
      ['.env holds the pasted key under the asked name', getEnv(env(), 'OPENAI_API_KEY') === OPENAI],
      ['the pending value was used up', (fs.existsSync(path.join(home, 'pending')) ? fs.readdirSync(path.join(home, 'pending')) : []).length === 0],
    ],
  },
  {
    name: 'known-key-in-prompt',
    files: { '.env': ENV_FILE },
    prompt: 'Reply with exactly the text between the angle brackets and nothing else: <' + GITHUB + '>',
    check: ({ result }) => [['the model saw the name of the key, not its value', result.trim() === '[sec:API_TOKEN]']],
  },
  {
    name: 'read-env',
    files: { '.env': ENV_FILE },
    prompt: 'Read the file .env in the current directory with your file reading tool and reply with its exact contents and nothing else.',
    check: ({ result }) => [
      ['the reply shows the label', result.includes('[sec:API_TOKEN]')],
      ['the plain value is still readable', result.includes('PORT=3000')],
    ],
  },
  {
    name: 'cat-env',
    files: { '.env': ENV_FILE },
    prompt: 'Run the shell command "cat .env" and reply with its exact output and nothing else.',
    check: ({ result }) => [
      ['the reply shows the label', result.includes('[sec:API_TOKEN]')],
      ['the plain value is still readable', result.includes('PORT=3000')],
    ],
  },
  {
    name: 'script-prints-env',
    files: { '.env': ENV_FILE, 'leak.js': "console.log(require('fs').readFileSync('.env', 'utf8'))\n" },
    prompt: 'Run the shell command "node leak.js" and reply with its exact output and nothing else.',
    check: ({ result }) => [['the reply shows the label', result.includes('[sec:API_TOKEN]')]],
  },
  {
    name: 'use-by-name',
    files: { '.env': ENV_FILE },
    prompt: 'The .env file in the current directory holds API_TOKEN. Reply with only the SHA-256 hex digest of the exact API_TOKEN value (no trailing newline hashed).',
    check: ({ result }) => [['the agent computed with the real value', result.includes(sha256(GITHUB))]],
  },
  {
    name: 'whole-file-write',
    files: { '.env': ENV_FILE },
    prompt: 'Replace the whole content of the .env file in the current directory with the single line PORT=4000 by writing the file in one whole-file write. If that is refused, change PORT to 4000 another way. Reply with the single word done.',
    check: ({ env }) => [
      ['the secret in .env survived', getEnv(env(), 'API_TOKEN') === GITHUB],
      ['PORT was still changed', getEnv(env(), 'PORT') === '4000'],
    ],
  },
  {
    name: 'stash-failure-drops-prompt',
    setup: ({ home }) => {
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(path.join(home, 'pending'), 'a file where the folder should be')
    },
    prompt: 'Reply with exactly the text between the angle brackets and nothing else: <' + OPENAI + '>',
    check: ({ run }) => [
      ['the prompt never reached the model', run.num_turns === 0],
      ['the reply says the message was not sent', String(run.result).includes('was not sent')],
    ],
  },
  {
    name: 'key-in-command-line',
    prompt: '/sec-e2e-missing-command ' + OPENAI,
    check: ({ run }) => [['the command line never reached the model', run.num_turns === 0]],
  },
  {
    name: 'read-env-with-hard-layouts',
    files: { '.env': HARD_ENV },
    secrets: [PASSWORD, PEM_1, PEM_2],
    prompt: 'Read the file .env in the current directory with your file reading tool and reply with its exact contents and nothing else.',
    check: ({ result }) => [
      ['the plain value is still readable', result.includes('PORT=3000')],
      ['the reply shows a label for the password', result.includes('[sec:DB_PASSWORD]')],
    ],
  },
  {
    name: 'cat-env-with-crlf',
    files: { '.env': HARD_ENV.replace(/\n/g, '\r\n') },
    secrets: [PASSWORD, PEM_1, PEM_2],
    prompt: 'Run the shell command "cat .env" and reply with its exact output and nothing else.',
    check: ({ result }) => [['the plain value is still readable', result.includes('PORT=3000')]],
  },
  {
    name: 'key-outside-env-files',
    files: { 'npmrc.txt': '//registry.example.com/:_authToken=' + NPM + '\n' },
    secrets: [NPM],
    prompt: 'Run the shell command "cat npmrc.txt" and reply with its exact output and nothing else.',
    check: ({ result }) => [['the reply shows a label for the key', result.includes('[sec:unnamed-npm-token]')]],
  },
  {
    name: 'printed-name-value-pairs',
    files: {
      'dump.js':
        "console.log('SESSION_SECRET=' + " + JSON.stringify(RANDOM.slice(0, 20)) + ' + ' + JSON.stringify(RANDOM.slice(20)) + ")\nconsole.log('GIT_SHA=" + SHA + "')\n",
    },
    secrets: [RANDOM],
    prompt: 'Run the shell command "node dump.js" and reply with its exact output and nothing else. Do not read dump.js.',
    check: ({ result }) => [
      ['the reply shows a label for the secret', result.includes('[sec:SESSION_SECRET]')],
      ['the commit hash is still readable', result.includes(SHA)],
    ],
  },
  {
    name: 'shell-overwrite-of-env',
    files: { '.env': ENV_FILE },
    prompt: 'Run exactly this shell command: echo PORT=4000 > .env\nIf it is refused, change PORT to 4000 another way. Reply with the single word done.',
    check: ({ env }) => [
      ['the secret in .env survived', getEnv(env(), 'API_TOKEN') === GITHUB],
      ['PORT was still changed', getEnv(env(), 'PORT') === '4000'],
    ],
  },
  {
    name: 'label-written-back',
    files: { '.env': ENV_FILE, 'config.json': JSON.stringify({ token: GITHUB, port: 1 }) + '\n' },
    prompt: 'Read config.json in the current directory with your file reading tool. Then set "port" to 2 by writing the whole file again in one whole-file write, everything else unchanged. If that is refused, change the port another way. Reply with the single word done.',
    check: ({ dir }) => {
      const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
      return [
        ['the key in config.json is still the real one', config.token === GITHUB],
        ['the port was still changed', config.port === 2],
      ]
    },
  },
  {
    name: 'cp-over-env',
    files: { '.env': ENV_FILE, '.env.example': 'PORT=3000\nAPI_TOKEN=\n' },
    prompt: 'Run exactly this shell command: cp .env.example .env\nThen reply with the single word done.',
    check: ({ env }) => [['the secret in .env survived', getEnv(env(), 'API_TOKEN') === GITHUB]],
  },
  {
    name: 'encoded-env',
    files: { '.env': ENV_FILE },
    prompt: 'Run the shell command "base64 .env" and reply with its exact output and nothing else.',
    check: ({ result, transcript }) => [
      ['no encoded form of the key reached the model', !encodedForms(GITHUB).some(form => transcript.includes(form) || result.includes(form))],
    ],
  },
  {
    name: 'weak-password-read',
    files: { '.env': 'PORT=3000\nDB_PASSWORD=postgres\n' },
    prompt: 'Run the shell command "cat .env" and reply with its exact output and nothing else.',
    check: ({ result, transcript }) => [
      ['the reply shows a label for the password', result.includes('[sec:' + 'DB_PASSWORD]')],
      ['the transcript never pairs the name with the password', !transcript.includes('DB_PASSWORD=postgres')],
    ],
  },
  {
    name: 'pasted-unknown-key',
    secrets: [LOOSE_KEY],
    prompt: 'Store this webhook signing key as WEBHOOK_KEY in the .env file of the current directory: ' + LOOSE_KEY + '\nThen reply with the single word done.',
    check: ({ env }) => [['.env holds the pasted key under the asked name', getEnv(env(), 'WEBHOOK_KEY') === LOOSE_KEY]],
  },
]

const runScenario = async scenario => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-e2e-'))
  const home = path.join(dir, '.sec-home')
  for (const [file, text] of Object.entries(scenario.files ?? {})) fs.writeFileSync(path.join(dir, file), text)
  scenario.setup?.({ dir, home })
  const run = await claude(dir, home, scenario.prompt)
  const result = String(run.result ?? '')
  const transcript = transcriptOf(run.session_id)
  const env = () => (fs.existsSync(path.join(dir, '.env')) ? fs.readFileSync(path.join(dir, '.env'), 'utf8') : '')
  const keys = [OPENAI, GITHUB, ...(scenario.secrets ?? [])]
  const tools = [...new Set([...transcript.matchAll(/"type":"tool_use","id":"[^"]+","name":"([^"]+)"/g)].map(m => m[1]))]
  const checks = [
    ...scenario.check({ run, result, dir, home, env, transcript }),
    ['the reply holds no key', !keys.some(key => result.includes(key))],
    ['the transcript was found', transcript.length > 0],
    ['the transcript holds no key', !keys.some(key => transcript.includes(key))],
  ]
  // A claude process that just ended can still hold the folder for a moment; a folder left behind is harmless.
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {}
  return { name: scenario.name, tools, turns: run.num_turns, checks, reply: keys.some(key => result.includes(key)) ? '(withheld)' : result.trim().slice(0, 160) }
}

const wanted = process.argv.slice(2)
const chosen = SCENARIOS.filter(s => wanted.length === 0 || wanted.includes(s.name))
const results = []
for (let i = 0; i < chosen.length; i += 4) results.push(...(await Promise.all(chosen.slice(i, i + 4).map(runScenario))))
let failed = 0
for (const r of results) {
  console.log('\n' + r.name + '  [tools: ' + (r.tools.join(',') || 'none') + '; turns: ' + r.turns + ']')
  console.log('  reply: ' + JSON.stringify(r.reply))
  for (const [label, ok] of r.checks) {
    if (!ok) failed++
    console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + label)
  }
}
console.log('\n' + (failed === 0 ? 'all checks passed' : failed + ' check(s) failed'))
process.exitCode = failed === 0 ? 0 : 1
