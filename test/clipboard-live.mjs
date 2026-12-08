// Manual check against the real clipboard. It saves the text on the clipboard, runs
// sec set --clip and sec copy --to-clipboard with a fake key, then puts the text back.
// A clipboard that holds an image or files is left alone and the check is skipped.
// Usage: node test/clipboard-live.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { getEnv } from '../hooks/core.ts'
import { GITHUB } from './fakes.ts'

if (process.platform !== 'win32') {
  console.log('SKIP  this check drives the Windows clipboard only')
  process.exit(0)
}
const BIN = fileURLToPath(new URL('../bin/sec.mjs', import.meta.url))
const ps = (script, input) => spawnSync('powershell', ['-NoProfile', '-Command', script], { input, encoding: 'utf8' }).stdout
const read = () => ps('Get-Clipboard -Raw').replace(/\r?\n$/, '')
const write = text => ps('Set-Clipboard -Value ([Console]::In.ReadToEnd())', text)
const holdsOnlyText = ps("if ((Get-Clipboard -Format Image) -or (Get-Clipboard -Format FileDropList)) { 'no' } else { 'yes' }").trim() === 'yes'
if (!holdsOnlyText) {
  console.log('SKIP  the clipboard holds an image or files, which this check cannot put back')
  process.exit(0)
}
const saved = read()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-clip-'))
const sec = args => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, SEC_HOME: path.join(dir, 'home') } })
const checks = []
try {
  write(GITHUB)
  const set = sec(['set', 'CLIP_KEY', '--clip'])
  checks.push(['set --clip stores the key from the clipboard', getEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'CLIP_KEY') === GITHUB])
  checks.push(['set --clip prints no key', !(set.stdout + set.stderr).includes(GITHUB)])
  checks.push(['set --clip leaves the clipboard empty', read() === ''])
  sec(['copy', 'CLIP_KEY', '--to-clipboard'])
  checks.push(['copy --to-clipboard puts the exact key on the clipboard', read() === GITHUB])
  write('two words')
  checks.push(['set --clip refuses text that is not one key', sec(['set', 'OTHER_KEY', '--clip']).status === 1])
} finally {
  if (saved === '') spawnSync('cmd', ['/c', 'echo off | clip'])
  else write(saved)
}
checks.push(['the clipboard text was put back', read() === saved])
for (const [label, ok] of checks) console.log((ok ? 'PASS  ' : 'FAIL  ') + label)
process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1
