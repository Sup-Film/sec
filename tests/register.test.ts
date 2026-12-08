import { expect, test } from 'claude-code/testing'

type Body = Extract<Parameters<typeof test>[number], (...args: never[]) => unknown>
type On = Parameters<Body>[1]
type Disk = Record<string, string>

const TOKEN = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(2)
const PASTED = 'sk-proj-' + 'Qw3rTy7uIo9pAs2dFg5h'.repeat(2)
const ENV_FILE = 'PORT=3000\nAPI_TOKEN=' + TOKEN + '\n'

type Faults = { cwd?: () => boolean; write?: boolean }

// The engine hands a hook the path in the host's form: C:\p1\.env for /p1/.env on Windows.
const plain = (path: string): string => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

// A prompt as the person types it in the composer.
const typed = (text: string) => ({ text, wait: true, origin: { kind: 'composer' as const } })

// Each hook here stands for the engine. The disk is a map of path to text.
const stand = (on: On, cwd: string, disk: Disk, faults: Faults = {}): void => {
  on('session.cwd', () => {
    if (faults.cwd?.()) throw new Error('gone')
    return { value: cwd }
  })
  on('clock.now', () => ({ value: 1000 }))
  on('env.get', (_, e) => ({ value: e.name === 'SEC_HOME' ? cwd + '/sechome' : undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.read', (_, e) => ({ value: disk[plain(e.path)] ?? '' }))
  on('fs.write', (_, e) => {
    if (faults.write) throw new Error('disk full')
    disk[plain(e.path)] = e.text
    return { value: undefined }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(disk)
      .filter(path => path.startsWith(plain(e.path) + '/') && !path.slice(plain(e.path).length + 1).includes('/'))
      .map(path => ({ name: path.slice(plain(e.path).length + 1), kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })),
  }))
}

test('a tool result shows a label where an env file value was', async ($, on) => {
  stand(on, '/p1', { '/p1/.env': ENV_FILE })
  on('tool.call', () => ({ result: { stdout: ENV_FILE } }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'cat .env' })

  expect(ran.result).toEqual({ stdout: 'PORT=3000\nAPI_TOKEN=[sec:API_TOKEN]\n' })
  expect((ran.context ?? []).join(' ').includes('sec hid secret values')).toBe(true)
})

test('a result with no secret comes back as the tool gave it', async ($, on) => {
  stand(on, '/p2', { '/p2/.env': ENV_FILE })
  on('tool.call', () => ({ result: { stdout: 'PORT=3000\nbuild ok\n' } }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'npm run build' })

  expect(ran.result).toEqual({ stdout: 'PORT=3000\nbuild ok\n' })
  expect(ran.context).toBeUndefined()
})

test('a key that no env file holds is hidden by its format', async ($, on) => {
  stand(on, '/p3', {})
  on('tool.call', () => ({ result: { stdout: '//registry.example.com/:_authToken=' + TOKEN } }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'cat ~/.npmrc' })

  expect(ran.result).toEqual({ stdout: '//registry.example.com/:_authToken=[sec:unnamed-github-token]' })
})

test('a result from a connector tool is masked at any depth', async ($, on) => {
  stand(on, '/p15', { '/p15/.env': ENV_FILE })
  on('tool.call', () => ({ result: { content: [{ type: 'text', text: 'token ' + TOKEN }], pages: 1 } }))

  const ran = await $.tool.call({ tool: 'mcp__docs__fetch', url: 'https://example.com' })

  expect(ran.result).toEqual({ content: [{ type: 'text', text: 'token [sec:API_TOKEN]' }], pages: 1 })
})

test('an env file that a tool made is masked in the next result', async ($, on) => {
  const disk: Disk = {}
  stand(on, '/p4', disk)
  on('tool.call', (_, e) => {
    if (e.tool !== 'Bash') return { result: {} }
    if (e.command === 'npm run dev') return { result: { stdout: 'session secret is correct-horse-battery' } }
    disk['/p4/.env.local'] = 'SESSION_SECRET=correct-horse-battery\n'
    return { result: { stdout: 'pulled' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'npm run dev' })
  await $.tool.call({ tool: 'Bash', command: 'vercel env pull' })
  const ran = await $.tool.call({ tool: 'Bash', command: 'npm run dev' })

  expect(ran.result).toEqual({ stdout: 'session secret is [sec:SESSION_SECRET]' })
})

test('a value that a tool changed is masked in that tool result', async ($, on) => {
  const disk: Disk = { '/p5/.env': 'DB_PASSWORD=first-pass-word\n' }
  stand(on, '/p5', disk)
  on('tool.call', (_, e) => {
    if (e.tool !== 'Bash' || e.command !== './rotate.sh') return { result: { stdout: 'ok' } }
    disk['/p5/.env'] = 'DB_PASSWORD=second-pass-word\n'
    return { result: { stdout: 'new password: second-pass-word' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const ran = await $.tool.call({ tool: 'Bash', command: './rotate.sh' })

  expect(ran.result).toEqual({ stdout: 'new password: [sec:DB_PASSWORD]' })
})

test('Write over an env file that holds secrets is refused before the tool runs', async ($, on) => {
  stand(on, '/p6', { '/p6/.env': ENV_FILE, '/p6/.env.local': 'PORT=3000\n' })
  const ran: string[] = []
  on('tool.call', (_, e) => {
    if (e.tool === 'Write') ran.push(e.file_path)
    return { result: {} }
  })

  const refused = await $.tool.call({ tool: 'Write', file_path: '/p6/.env', content: 'PORT=1\n' })
  await $.tool.call({ tool: 'Write', file_path: '/p6/.env.local', content: 'PORT=1\n' })

  expect(String(refused.deny).includes('holds secrets')).toBe(true)
  expect(ran).toEqual(['/p6/.env.local'])
})

test('a command that would replace an env file is refused and one that adds a line runs', async ($, on) => {
  stand(on, '/p7', { '/p7/.env': ENV_FILE })
  const ran: string[] = []
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash') ran.push(e.command)
    return { result: {} }
  })

  const refused = await $.tool.call({ tool: 'Bash', command: 'echo PORT=1 > .env' })
  await $.tool.call({ tool: 'Bash', command: 'echo DEBUG=1 >> .env' })

  expect(String(refused.deny).includes('holds secrets')).toBe(true)
  expect(ran).toEqual(['echo DEBUG=1 >> .env'])
})

test('a label that sec showed cannot be written back as if it were the value', async ($, on) => {
  stand(on, '/p8', { '/p8/.env': 'PORT=3000\n' })
  const wrote: string[] = []
  on('tool.call', (_, e) => {
    if (e.tool === 'Write') wrote.push(e.content)
    return { result: e.tool === 'Read' ? { text: '{"token":"' + TOKEN + '"}' } : {} }
  })

  const read = await $.tool.call({ tool: 'Read', file_path: '/p8/config.json' })
  const refused = await $.tool.call({
    tool: 'Write',
    file_path: '/p8/config.json',
    content: '{"token":"[sec:unnamed-github-token]","port":1}',
  })
  await $.tool.call({ tool: 'Write', file_path: '/p8/notes.md', content: 'a label looks like [sec:SOME_NAME]' })

  expect(read.result).toEqual({ text: '{"token":"[sec:unnamed-github-token]"}' })
  expect(String(refused.deny).includes('[sec:unnamed-github-token] is a label')).toBe(true)
  expect(wrote).toEqual(['a label looks like [sec:SOME_NAME]'])
})

test('the label of a stored value cannot be run as if it were the value', async ($, on) => {
  stand(on, '/p9', { '/p9/.env': ENV_FILE })
  let ran = 0
  on('tool.call', () => {
    ran++
    return { result: {} }
  })

  const refused = await $.tool.call({ tool: 'Bash', command: 'curl -H "Authorization: Bearer [sec:API_TOKEN]" https://example.com' })

  expect(String(refused.deny).includes('[sec:API_TOKEN] is a label')).toBe(true)
  expect(ran).toBe(0)
})

test('a failure after the tool ran withholds the result', async ($, on) => {
  let hasRun = false
  stand(on, '/p10', { '/p10/.env': ENV_FILE }, { cwd: () => hasRun })
  on('tool.call', () => {
    hasRun = true
    return { result: { stdout: ENV_FILE } }
  })

  const ran = await $.tool.call({ tool: 'Bash', command: 'cat .env' })

  expect(String(ran.deny).includes('the result was withheld')).toBe(true)
  expect(JSON.stringify(ran).includes(TOKEN)).toBe(false)
})

test('a pasted key enters the prompt as a label and is kept for sec set', async ($, on) => {
  const disk: Disk = {}
  stand(on, '/p11', disk)
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))

  const entered = await $.prompt.submit(typed('set this as OPENAI_API_KEY ' + PASTED))

  const label = /\{\{sec:(k[a-z0-9]+)\}\}/.exec(entered.text ?? '')
  expect(entered.text).toBe('set this as OPENAI_API_KEY ' + label?.[0])
  expect(disk['/p11/sechome/pending/' + label?.[1]]).toBe(PASTED)
  expect((entered.context ?? []).join(' ').includes('sec set NAME --from')).toBe(true)
})

test('a prompt that holds a stored value enters with its name instead', async ($, on) => {
  stand(on, '/p12', { '/p12/.env': ENV_FILE })
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))

  const entered = await $.prompt.submit(typed('why does ' + TOKEN + ' get a 401?'))

  expect(entered.text).toBe('why does [sec:API_TOKEN] get a 401?')
})

test('a prompt with no secret enters as typed', async ($, on) => {
  stand(on, '/p13', { '/p13/.env': ENV_FILE })
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))

  const entered = await $.prompt.submit(typed('run the tests'))

  expect(entered.text).toBe('run the tests')
  expect(entered.context).toBeUndefined()
})

test('a pasted key that cannot be kept stops the prompt', async ($, on) => {
  stand(on, '/p14', {}, { write: true })
  let hasEntered = false
  on('prompt.submit', (_, e) => {
    hasEntered = true
    return { text: e.text }
  })

  const entered = await $.prompt.submit(typed('use ' + PASTED))

  expect(typeof entered.drop).toBe('string')
  expect(hasEntered).toBe(false)
})

const label = (name: string): string => '[sec:' + name + ']'

test('an env file that a command replaced is put back, and the agent is told why', async ($, on) => {
  const disk: Disk = { '/p20/.env': ENV_FILE, '/p20/.env.example': 'PORT=3000\nAPI_TOKEN=\n' }
  stand(on, '/p20', disk)
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash' && e.command === 'cp .env.example .env') disk['/p20/.env'] = disk['/p20/.env.example'] ?? ''
    return { result: { stdout: '' } }
  })

  const ran = await $.tool.call({ tool: 'Bash', command: 'cp .env.example .env' })

  expect(disk['/p20/.env']).toBe(ENV_FILE)
  expect((ran.context ?? []).join(' ').includes('sec put back')).toBe(true)
  expect((ran.context ?? []).join(' ').includes('API_TOKEN')).toBe(true)
})

test('an env file that a command deleted is put back', async ($, on) => {
  const disk: Disk = { '/p21/.env': ENV_FILE }
  stand(on, '/p21', disk)
  on('tool.call', () => {
    delete disk['/p21/.env']
    return { result: { stdout: '' } }
  })

  await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item .env' })

  expect(disk['/p21/.env']).toBe(ENV_FILE)
})

test('a script that writes a label into an env file has the value put back and keeps its other changes', async ($, on) => {
  const disk: Disk = { '/p22/.env': ENV_FILE }
  stand(on, '/p22', disk)
  on('tool.call', () => {
    disk['/p22/.env'] = 'PORT=4000\nAPI_TOKEN=' + label('API_TOKEN') + '\n'
    return { result: { stdout: 'saved' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'node save-config.js' })

  expect(disk['/p22/.env']).toBe(ENV_FILE.replace('PORT=3000', 'PORT=4000'))
})

test('sec unset and a changed value are left as they are', async ($, on) => {
  const disk: Disk = { '/p23/.env': ENV_FILE }
  stand(on, '/p23', disk)
  on('tool.call', (_, e) => {
    if (e.tool !== 'Bash') return { result: {} }
    if (e.command === 'sec unset API_TOKEN') disk['/p23/.env'] = 'PORT=3000\n'
    if (e.command === './rotate.sh') disk['/p23/.env'] = 'PORT=3000\nAPI_TOKEN=' + PASTED + '\n'
    return { result: { stdout: 'ok' } }
  })

  await $.tool.call({ tool: 'Bash', command: './rotate.sh' })
  expect(disk['/p23/.env']).toBe('PORT=3000\nAPI_TOKEN=' + PASTED + '\n')
  await $.tool.call({ tool: 'Bash', command: 'sec unset API_TOKEN' })
  expect(disk['/p23/.env']).toBe('PORT=3000\n')
})

test('a key with no known format enters the prompt as a label', async ($, on) => {
  const disk: Disk = {}
  stand(on, '/p24', disk)
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  const key = 'Xk9mQ2pLw4ZtR7vN3bH8cJ5dF1gK6sTq'

  const entered = await $.prompt.submit(typed('the webhook key is ' + key))

  const id = /\{\{sec:(k[a-z0-9]+)\}\}/.exec(entered.text ?? '')?.[1]
  expect(entered.text).toBe('the webhook key is {{sec:' + id + '}}')
  expect(disk['/p24/sechome/pending/' + id]).toBe(key)
})

test('a weak password from an env file is hidden where its name comes first', async ($, on) => {
  stand(on, '/p25', { '/p25/.env': 'DB_PASSWORD=postgres\n' })
  on('tool.call', () => ({ result: { stdout: 'DB_PASSWORD=postgres\nconnected to postgres' } }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'cat .env; ./check-db' })

  expect(ran.result).toEqual({ stdout: 'DB_PASSWORD=' + label('DB_PASSWORD') + '\nconnected to postgres' })
})

test('an env file that holds a label and an empty repeat is left alone by an unrelated call', async ($, on) => {
  const text = ENV_FILE + 'OTHER_KEY=' + label('OTHER_KEY') + '\nAPI_TOKEN=\n'
  const disk: Disk = { '/p25/.env': text }
  stand(on, '/p25', disk)
  on('tool.call', () => ({ result: { stdout: 'tests passed' } }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'npm test' })

  expect(disk['/p25/.env']).toBe(text)
  expect((ran.context ?? []).join(' ').includes('sec put back')).toBe(false)
})

test('sec unset run from inside a script is left as it is', async ($, on) => {
  const disk: Disk = { '/p26/.env': ENV_FILE }
  stand(on, '/p26', disk)
  on('tool.call', () => {
    disk['/p26/.env'] = 'PORT=3000\n'
    return { result: { stdout: '' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'node -e "require(\'child_process\').execSync(\'sec unset API_TOKEN\')"' })

  expect(disk['/p26/.env']).toBe('PORT=3000\n')
})

test('a label for a value waiting to be stored cannot be written into a file', async ($, on) => {
  const disk: Disk = { '/p27/.env': 'PORT=3000\n' }
  stand(on, '/p27', disk)
  on('tool.call', () => ({ result: { stdout: '' } }))

  const ran = await $.tool.call({ tool: 'Bash', command: "echo 'NEW_KEY={{sec:k1abc0}}' >> .env" })

  expect(typeof ran.deny).toBe('string')
})

test('an error result that shows a secret reaches the model hidden', async ($, on) => {
  const disk: Disk = { '/p28/.env': ENV_FILE }
  stand(on, '/p28', disk)
  on('tool.call', () => ({ isError: true, result: 'auth failed for ' + TOKEN, text: 'auth failed for ' + TOKEN }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'node deploy.js' })

  expect(JSON.stringify(ran).includes(TOKEN)).toBe(false)
  expect(JSON.stringify(ran).includes(label('API_TOKEN'))).toBe(true)
  expect(String(ran.deny).startsWith('Bash ran and failed:')).toBe(true)
})

test('a command that only mentions sec still has a removed secret put back', async ($, on) => {
  const disk: Disk = { '/p29/.env': ENV_FILE }
  stand(on, '/p29', disk)
  on('tool.call', () => {
    disk['/p29/.env'] = 'PORT=3000\nAPI_TOKEN=your-token-here\n'
    return { result: { stdout: '' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'git commit -m "docs: how sec set works" && cp .env.example .env' })

  expect(disk['/p29/.env']).toBe(ENV_FILE)
})
