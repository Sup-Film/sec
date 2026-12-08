#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import {
  clipboardKey,
  createMasker,
  getEnv,
  hideShapes,
  isSecret,
  isSensitiveName,
  parseEnv,
  parsePendingLabel,
  secretsOf,
  setEnv,
  shapeOf,
  unsetEnv,
} from '../hooks/core.ts'

const HOME = process.env.SEC_HOME || path.join(os.homedir(), '.sec')
const PENDING = path.join(HOME, 'pending')
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000

const USAGE = [
  'sec lets you use secrets by name without seeing their values.',
  '',
  '  sec show                         list the names in .env, secret values hidden',
  '  sec set NAME --from LABEL        store the value behind a {{sec:...}} label',
  '  sec set NAME --clip              store the key on the clipboard, then clear it',
  '  sec set NAME --stdin             store what is piped in',
  '  sec set NAME=VALUE               store a value that is not secret',
  '  sec unset NAME                   remove a name',
  '  sec gen NAME [--bytes N] [--hex] [--force]   create a random secret',
  '  sec check NAME                   length, format and fingerprint of a value',
  '  sec copy NAME --to FILE [--as OTHER]         copy a value to another env file',
  '  sec copy NAME --to-clipboard     put a value on the clipboard for the user',
  "  sec run 'COMMAND'                run COMMAND with .env loaded, secrets hidden in its output",
  '',
  'Every command takes --env FILE (default .env). sec run takes it more than once.',
  "Quote the command for sec run with single quotes so $NAME expands inside it.",
].join('\n')

class Fail extends Error {
  constructor(message, code = 1) {
    super(message)
    this.code = code
  }
}

const usage = message => new Fail(message + '\nRun sec help for the commands.', 2)

const parseArgs = (argv, flags, stopAtPositional = false) => {
  const opts = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      rest.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith('--')) {
      if (stopAtPositional) {
        rest.push(...argv.slice(i))
        break
      }
      rest.push(arg)
      continue
    }
    const name = arg.slice(2)
    const kind = flags[name]
    if (!kind) throw usage('unknown option ' + arg)
    if (kind === 'bool') {
      opts[name] = true
      continue
    }
    const value = argv[++i]
    if (value === undefined) throw usage(arg + ' needs a value')
    if (kind === 'list') (opts[name] ??= []).push(value)
    else opts[name] = value
  }
  return { opts, rest }
}

const readText = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined)

const requireText = file => {
  const text = readText(file)
  if (text === undefined) throw new Fail('there is no ' + file + ' here')
  return text
}

const validName = name => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name ?? '')) throw usage('a name looks like OPENAI_API_KEY')
  return name
}

const describe = (name, value) => {
  const shape = shapeOf(value)
  return value.length + ' chars' + (shape ? ', ' + shape : '')
}

const purgePending = () => {
  if (!fs.existsSync(PENDING)) return
  for (const id of fs.readdirSync(PENDING)) {
    const file = path.join(PENDING, id)
    if (Date.now() - fs.statSync(file).mtimeMs > PENDING_MAX_AGE_MS) fs.rmSync(file, { force: true })
  }
}

const run = (program, args, input) => {
  const r = spawnSync(program, args, { input, encoding: 'utf8', windowsHide: true })
  if (r.error || r.status !== 0) throw new Fail('the clipboard is not reachable (' + program + ' failed)')
  return r.stdout
}

// Windows keeps a history of the clipboard (Win+V) and may sync it to the cloud.
// A value sec writes is marked to stay out of both. A key sec reads is deleted
// from the history along with the clipboard.
const WINRT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$C = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType = WindowsRuntime]',
  "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  'function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(); $task.Result }',
]

const FORGET_PS = [
  ...WINRT,
  '$value = [Console]::In.ReadToEnd()',
  '$text = [Windows.ApplicationModel.DataTransfer.StandardDataFormats]::Text',
  'if ($C::IsHistoryEnabled()) {',
  '  $history = Wait-Op ($C::GetHistoryItemsAsync()) ([Windows.ApplicationModel.DataTransfer.ClipboardHistoryItemsResult])',
  '  foreach ($item in $history.Items) {',
  '    if (-not $item.Content.Contains($text)) { continue }',
  '    if ((Wait-Op ($item.Content.GetTextAsync()) ([string])).Trim() -ceq $value) { [void]$C::DeleteItemFromHistory($item) }',
  '  }',
  '}',
].join('\n')

const PRIVATE_WRITE_PS = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  '$data = New-Object System.Windows.Forms.DataObject',
  '$data.SetText([Console]::In.ReadToEnd())',
  "foreach ($format in 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') { $data.SetData($format, (New-Object System.IO.MemoryStream(, [byte[]](0, 0, 0, 0)))) }",
  '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)',
].join('\n')

const CLIPBOARD = {
  win32: {
    read: () => run('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw']),
    write: text => run('powershell', ['-NoProfile', '-STA', '-Command', PRIVATE_WRITE_PS], text),
    forget: value => {
      run('cmd', ['/c', 'echo off | clip'])
      try {
        run('powershell', ['-NoProfile', '-STA', '-Command', FORGET_PS], value)
      } catch {
        console.error('sec: the clipboard is cleared, but the key may still be in the clipboard history (Win+V)')
      }
    },
  },
  darwin: {
    read: () => run('pbpaste', []),
    write: text => run('pbcopy', [], text),
    forget: () => run('pbcopy', [], ''),
  },
  linux: {
    read: () => run('wl-paste', ['-n']),
    write: text => run('wl-copy', [], text),
    forget: () => run('wl-copy', ['--clear']),
  },
}

const clipboard = () => {
  const c = CLIPBOARD[process.platform]
  if (!c) throw new Fail('the clipboard is not supported on ' + process.platform)
  return c
}

const sourceValue = (opts, literal) => {
  const sources = [opts.from !== undefined, opts.stdin === true, opts.clip === true, literal !== undefined]
  if (sources.filter(Boolean).length !== 1) {
    throw usage('give the value one way: NAME=VALUE, --from LABEL, --clip or --stdin')
  }
  if (literal !== undefined) return { value: literal, done: () => {} }
  if (opts.stdin) {
    const value = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    if (value === '') throw new Fail('nothing was piped in')
    return { value, done: () => {} }
  }
  if (opts.clip) {
    const key = clipboardKey(clipboard().read())
    if ('problem' in key) throw new Fail(key.problem + '. Copy the key and run this again.')
    return { value: key.value, done: () => clipboard().forget(key.value) }
  }
  const id = parsePendingLabel(opts.from)
  if (!id) throw usage('a label looks like {{sec:k1abc0}}')
  const file = path.join(PENDING, id)
  const value = readText(file)
  if (value === undefined) throw new Fail('no value is waiting behind {{sec:' + id + '}}. It may have been stored already.')
  return { value, done: () => fs.rmSync(file, { force: true }) }
}

const writeEnv = (file, text) => {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  fs.writeFileSync(file, text)
}

const COMMANDS = {
  show: argv => {
    const { opts } = parseArgs(argv, { env: 'value' })
    const file = opts.env ?? '.env'
    for (const line of parseEnv(requireText(file))) {
      const raw = line.raw.replace(/\r$/, '')
      if (line.kind === 'other') {
        if (raw !== '') console.log(hideShapes(raw))
      } else if (line.value !== '' && (isSecret(line.name, line.value) || isSensitiveName(line.name))) {
        const prefix = line.kind === 'commented' ? '# ' : ''
        console.log(prefix + line.name + '=[secret, ' + describe(line.name, line.value) + ']')
      } else {
        console.log(hideShapes(raw))
      }
    }
  },

  set: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'value', from: 'value', stdin: 'bool', clip: 'bool' })
    if (rest.length !== 1) throw usage('sec set takes one NAME or NAME=VALUE')
    const eq = rest[0].indexOf('=')
    const name = validName(eq === -1 ? rest[0] : rest[0].slice(0, eq))
    const file = opts.env ?? '.env'
    purgePending()
    const { value, done } = sourceValue(opts, eq === -1 ? undefined : rest[0].slice(eq + 1))
    const before = readText(file) ?? ''
    writeEnv(file, setEnv(before, name, value))
    done()
    const verb = getEnv(before, name) === undefined ? 'set' : 'replaced'
    console.log(name + ' ' + verb + ' in ' + file + ' (' + describe(name, value) + ')')
  },

  unset: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'value' })
    if (rest.length !== 1) throw usage('sec unset takes one NAME')
    const name = validName(rest[0])
    const file = opts.env ?? '.env'
    const { text, removed } = unsetEnv(requireText(file), name)
    if (removed === 0) throw new Fail(name + ' is not in ' + file)
    writeEnv(file, text)
    console.log(name + ' removed from ' + file)
  },

  gen: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'value', bytes: 'value', hex: 'bool', force: 'bool' })
    if (rest.length !== 1) throw usage('sec gen takes one NAME')
    const name = validName(rest[0])
    const bytes = Number(opts.bytes ?? 32)
    if (!Number.isInteger(bytes) || bytes < 16 || bytes > 1024) throw usage('--bytes is a whole number from 16 to 1024')
    const file = opts.env ?? '.env'
    const before = readText(file) ?? ''
    if (getEnv(before, name) !== undefined && !opts.force) {
      throw new Fail(name + ' already has a value in ' + file + '. Add --force to replace it.')
    }
    const value = crypto.randomBytes(bytes).toString(opts.hex ? 'hex' : 'base64url')
    writeEnv(file, setEnv(before, name, value))
    console.log(name + ' generated in ' + file + ' (' + value.length + ' chars)')
  },

  check: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'value' })
    if (rest.length !== 1) throw usage('sec check takes one NAME')
    const name = validName(rest[0])
    const file = opts.env ?? '.env'
    const value = getEnv(requireText(file), name)
    if (value === undefined) throw new Fail(name + ' is not set in ' + file)
    const fingerprint = crypto.createHash('sha256').update(value).digest('hex').slice(0, 8)
    console.log(name + ': set, ' + describe(name, value) + ', fingerprint ' + fingerprint)
    if (value === '') console.log('warning: the value is empty')
    if (value !== value.trim()) console.log('warning: the value starts or ends with whitespace')
    if (/[\r\n]/.test(value.trim())) console.log('warning: the value spans more than one line')
    if (/^["'].*["']$/s.test(value)) console.log('warning: the value itself is wrapped in quotes')
    if (/^(your[-_ ]|xxx|changeme|todo|replace[-_ ]?me|<)/i.test(value)) console.log('warning: the value looks like a placeholder')
  },

  copy: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'value', to: 'value', as: 'value', 'to-clipboard': 'bool' })
    if (rest.length !== 1) throw usage('sec copy takes one NAME')
    const name = validName(rest[0])
    const file = opts.env ?? '.env'
    if ((opts.to === undefined) === (opts['to-clipboard'] !== true)) throw usage('give --to FILE or --to-clipboard')
    const value = getEnv(requireText(file), name)
    if (value === undefined) throw new Fail(name + ' is not set in ' + file)
    if (opts['to-clipboard']) {
      clipboard().write(value)
      console.log(name + ' copied to the clipboard')
      return
    }
    const target = validName(opts.as ?? name)
    writeEnv(opts.to, setEnv(readText(opts.to) ?? '', target, value))
    console.log(name + ' copied to ' + opts.to + ' as ' + target)
  },

  run: argv => {
    const { opts, rest } = parseArgs(argv, { env: 'list' }, true)
    if (rest.length === 0) throw usage("sec run takes a command, as in sec run 'curl -H \"Authorization: Bearer $API_KEY\" https://example.com'")
    const files = opts.env ?? (fs.existsSync('.env') ? ['.env'] : [])
    const lines = files.flatMap(file => parseEnv(requireText(file)))
    const env = { ...process.env }
    for (const line of lines) if (line.kind === 'pair') env[line.name] = line.value
    const shell = findShell()
    const child = spawn(shell, ['-c', rest.join(' ')], { env, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true })
    const pipeMasked = (from, to) => {
      const masker = createMasker(secretsOf(lines))
      const decoder = new StringDecoder('utf8')
      from.on('data', chunk => to.write(masker.push(decoder.write(chunk))))
      from.on('end', () => to.write(masker.push(decoder.end()) + masker.end()))
    }
    pipeMasked(child.stdout, process.stdout)
    pipeMasked(child.stderr, process.stderr)
    child.on('error', () => {
      console.error('sec: cannot start the shell ' + shell + '. Set SEC_SHELL to a bash or sh program.')
      process.exitCode = 127
    })
    child.on('close', (code, signal) => {
      process.exitCode = code ?? (signal ? 1 : 0)
    })
  },

  help: () => console.log(USAGE),
}

const findShell = () => {
  if (process.env.SEC_SHELL) return process.env.SEC_SHELL
  if (process.platform !== 'win32') return 'bash'
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
  const installed = roots.filter(Boolean).map(root => path.join(root, 'Git', 'bin', 'bash.exe')).find(fs.existsSync)
  const onPath = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(dir => dir !== '' && !/[\\/]windows[\\/]system32/i.test(dir))
    .map(dir => path.join(dir, 'bash.exe'))
    .find(fs.existsSync)
  return installed ?? onPath ?? 'bash'
}

const [command = 'help', ...argv] = process.argv.slice(2)
try {
  const handler = COMMANDS[command === '--help' || command === '-h' ? 'help' : command]
  if (!handler) throw usage('unknown command ' + command)
  handler(argv)
} catch (error) {
  if (!(error instanceof Fail)) throw error
  console.error('sec: ' + error.message)
  process.exitCode = error.code
}
