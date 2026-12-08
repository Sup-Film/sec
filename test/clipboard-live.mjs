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
// How many items in the clipboard history (Win+V) hold exactly this text.
const inHistory = text =>
  Number(
    ps(
      [
        'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
        '$C = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType = WindowsRuntime]',
        "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
        'function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(); $task.Result }',
        '$value = [Console]::In.ReadToEnd()',
        '$n = 0',
        '$history = Wait-Op ($C::GetHistoryItemsAsync()) ([Windows.ApplicationModel.DataTransfer.ClipboardHistoryItemsResult])',
        'foreach ($item in $history.Items) { if ($item.Content.Contains("Text") -and (Wait-Op ($item.Content.GetTextAsync()) ([string])).Trim() -ceq $value) { $n++ } }',
        '$n',
      ].join('\n'),
      text,
    ).trim(),
  )
const historyOn = ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Clipboard' -ErrorAction SilentlyContinue).EnableClipboardHistory").trim() === '1'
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
  if (historyOn) {
    for (let i = 0; i < 20 && inHistory(GITHUB) === 0; i++) spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 100'])
    checks.push(['an ordinary copy shows up in the clipboard history', inHistory(GITHUB) > 0])
  }
  const set = sec(['set', 'CLIP_KEY', '--clip'])
  checks.push(['set --clip stores the key from the clipboard', getEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'CLIP_KEY') === GITHUB])
  checks.push(['set --clip prints no key', !(set.stdout + set.stderr).includes(GITHUB)])
  checks.push(['set --clip leaves the clipboard empty', read() === ''])
  if (historyOn) checks.push(['set --clip deletes the key from the clipboard history', inHistory(GITHUB) === 0])
  sec(['copy', 'CLIP_KEY', '--to-clipboard'])
  checks.push(['copy --to-clipboard puts the exact key on the clipboard', read() === GITHUB])
  if (historyOn) checks.push(['copy --to-clipboard keeps the key out of the clipboard history', inHistory(GITHUB) === 0])
  write('two words')
  checks.push(['set --clip refuses text that is not one key', sec(['set', 'OTHER_KEY', '--clip']).status === 1])
} finally {
  if (saved === '') spawnSync('cmd', ['/c', 'echo off | clip'])
  else write(saved)
}
checks.push(['the clipboard text was put back', read() === saved])
for (const [label, ok] of checks) console.log((ok ? 'PASS  ' : 'FAIL  ') + label)
process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1
