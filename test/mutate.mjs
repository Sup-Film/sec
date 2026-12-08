// Breaks the code one way at a time and reports whether the test suite notices.
// Usage: node test/mutate.mjs [WORDS]   (restores each file after its run; WORDS picks the mutations whose name holds them)
// A mutation of the mod is checked by claude plugin test, the others by node --test first.
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
const root = fileURLToPath(new URL('..', import.meta.url))
const MUTATIONS = [
  ['masking does nothing', 'hooks/core.ts', "if (!s.afterName && s.value !== '' && out.includes(s.value)) out = out.split(s.value).join(labelOf(s.name))", ''],
  ['stream masker holds nothing back', 'hooks/core.ts', 'const hold = Math.max(0, ...secrets.map(s => s.value.length - 1))', 'const hold = 0'],
  ['stream masker may cut inside a secret', 'hooks/core.ts', 'if (at !== -1 && at < cut) {', 'if (false) {'],
  ['every file counts as open', 'hooks/core.ts', "if (base === '.envrc' || base === '.env') return true", "if (base === '.envrc') return true"],
  ['any pending label is accepted', 'hooks/core.ts', '/^(?:\\{\\{sec:)?(k[a-z0-9]+)(?:\\}\\})?$/.exec(arg)?.[1]', '/^(.+)$/.exec(arg)?.[1]'],
  ["stock passwords count as secrets", "hooks/core.ts", "!(value.length < 16 && ", "!(value.length < 0 && "],
  ['known keys are stashed again', 'hooks/core.ts', 'let out = hideAfterName(maskText(text, known), known)', 'let out = text'],
  ['pending value is not used up', 'bin/sec.mjs', "return { value, done: () => fs.rmSync(file, { force: true }) }", 'return { value, done: () => {} }'],
  ["show prints values under secret names", "bin/sec.mjs", "} else if (line.value !== '' && (isSecret(line.name, line.value) || isSensitiveName(line.name))) {", "} else if (false) {"],
  ['run does not load the env file', 'bin/sec.mjs', "for (const line of lines) if (line.kind === 'pair') env[line.name] = line.value", ''],
  ['run loses the exit code', 'bin/sec.mjs', "process.exitCode = code ?? (signal ? 1 : 0)", 'process.exitCode = 0'],
  ['gen overwrites without --force', 'bin/sec.mjs', "if (getEnv(before, name) !== undefined && !opts.force) {", 'if (false) {'],
  ["a value is masked only as parsed, not as written", "hooks/core.ts", "const pieces = [line.value, line.written].flatMap(text =>", "const pieces = [line.value].flatMap(text =>"],
  ["commented keys are ignored", "hooks/core.ts", "if (commented) {", "if (false) {"],
  ["key formats are not hidden in results", "hooks/core.ts", "for (const key of findShapes(text)) out = out.split(key).join('[sec:unnamed-' + shapeOf(key) + ']')", ""],
  ["dumped NAME=value secrets are not hidden", "hooks/core.ts", "if (value === '' || value.startsWith('[sec:') || !isDumpedSecret(name, value)) return line", "return line"],
  ["hashes under plain names are hidden", "hooks/core.ts", " && (isSensitiveName(name) || !/^[0-9a-f-]+$/i.test(value))", ""],
  ["a pending value gets the wrong label", "hooks/core.ts", "name.startsWith(PENDING_NAME) ? pendingLabel(name.slice(PENDING_NAME.length)) : ", ""],
  ["a command that replaces an env file is not seen", "hooks/core.ts", "return [...new Set([...redirected, ...written])].filter(isSecretFile)", "return []"],
  ["adding a line counts as replacing the file", "hooks/core.ts", "(?<![>=-])>(?![>&])", ">"],
  ["mod: results are not masked", "hooks/register.ts", "const result = mapStrings(ran.result, text => hideSecrets(text, secrets))", "const result = ran.result"],
  ["mod: a failed check lets the result through", "hooks/register.ts", "? { deny: 'sec failed while checking this result for secret values, so the result was withheld. The call itself ran.' }", "? next(e)"],
  ["mod: values outlive a tool that changes them", "hooks/register.ts", "if (ran.isReadOnly !== true) {", "if (false) {"],
  ["mod: replacing an env file is allowed", "hooks/register.ts", "if (secretsOf(parseEnv(current)).length > 0) return { deny: 'sec: ' + path + WRITE_REFUSAL }", ""],
  ["mod: a label can be written back", "hooks/register.ts", "if (label) return { deny: 'sec: ' + label + LABEL_REFUSAL }", ""],
  ["mod: shown labels are forgotten", "hooks/register.ts", "if (!before.includes(label)) shown.add(label)", "void label"],
  ["mod: a pasted key is not kept", "hooks/register.ts", "for (const p of swapped.pending) await $.fs.write(pendingDir + p.id, p.value)", ""],
  ["mod: the prompt goes through when keeping the key fails", "hooks/register.ts", "return { drop: 'sec failed while a key was in the message, so the message was not sent.' }", "return next(e)"],
  ["mod: a prompt is not checked for stored values", "hooks/register.ts", "const known = await loadSecrets($, [])", "const known = []"],
  ["encoded forms are not hidden", "hooks/core.ts", "for (const encoded of encodedForms(form)) add({ name: l.name, value: encoded })", ""],
  ["weak passwords are dropped", "hooks/core.ts", "if (isWeakSecret(l.name, l.value)) add({ name: l.name, value: l.value, afterName: true })", ""],
  ["weak passwords are not hidden after their name", "hooks/core.ts", "if (!s.afterName || !out.includes(s.value)) continue", "continue"],
  ["keys with no format pass through prompts", "hooks/core.ts", "if (looksLikeKey(m[0]) && !shaped.some(key => key.includes(m[0]))) found.add(m[0])", ""],
  ["ordinary tokens count as keys", "hooks/core.ts", "!/[a-z]{9}/.test(token) &&", ""],
  ["assigned passwords pass through prompts", "hooks/core.ts", "if (PASSWORD_NAME.test(name)) return /[\\d\\W_]/.test(value) || value.length >= 12", "if (PASSWORD_NAME.test(name)) return false"],
  ["lost secrets go unnoticed", "hooks/core.ts", "    lost.push(name)\n", ""],
  ["mod: a removed secret is not put back", "hooks/register.ts", "await $.fs.write(path, now ? putBack(now, text, lost) : text)", ""],
  ["mod: sec unset is undone", "hooks/register.ts", ".filter(name => !changedBySec.has(name))", ""],
  ["mod: restore rewrites the whole file", "hooks/register.ts", "now ? putBack(now, text, lost) : text", "text"],
  ["mod: a pending label can be written", "hooks/register.ts", "if (pending[0]) return", "if (false) return"],
  ["mod: error results pass unmasked", "hooks/register.ts", "    if (ran.isError) {\n", "    if (ran.isError) {\n      return ran\n"],
  ["wrapped base64 is not joined", "hooks/core.ts", "hideWrapped(maskText(text, secrets), secrets)", "maskText(text, secrets)"],
  ["moved values count as lost", "hooks/core.ts", " || values.has(value)) continue", ") continue"],
  ["placeholders count as kept", "hooks/core.ts", "  if (value === '' || LABEL_IN_VALUE.test(value) || PLACEHOLDER.test(value)) return 0", "  if (value === '' || LABEL_IN_VALUE.test(value)) return 0"],
  ["prefixed ids count as keys", "hooks/core.ts", "    !PREFIXED_ID.test(token) &&\n", ""],
  ["bare key: names count as secret names", "hooks/core.ts", "words.length === 1 && /^(key|token)$/i.test(name)", "false"],
  ["wrapped base64 keeps its short last line apart", "hooks/core.ts", "    if (end > i && end < lines.length && /^[A-Za-z0-9+/=_-]+$/.test(stripCr(lines[end] ?? ''))) end++\n", ""],
  ["lines put back keep their own line endings", "hooks/core.ts", "raw.split('\\n').map(stripCr).join(eol)", "raw"],
  ["any word of a name makes a weak secret", "hooks/core.ts", "  namesSecret(name) &&", "  isSensitiveName(name) &&"],
  ["sec set --from labels are refused", "hooks/core.ts", ".replace(/--from\\s+[\"']?\\{\\{sec:k[a-z0-9]+\\}\\}/g, '')", ""],
  ["pasted images count as keys", "hooks/core.ts", "    !/^(iVBORw0KGgo|R0lGOD|UklGR)/.test(token) &&\n", ""],
  ["word parts count as key values", "hooks/core.ts", " && !value.split(/[-_.]/).some(part => /^[a-z]{3,}$/.test(part)))", ")"],
  ["x placeholders count as kept", "hooks/core.ts", "|(^|[_-])x{4,}$", ""],
]
const picked = process.argv.slice(2).join(' ')
for (const [label, file, from, to] of MUTATIONS.filter(m => m[0].includes(picked))) {
  const path = root + '/' + file
  const original = fs.readFileSync(path, 'utf8')
  if (!original.includes(from)) { console.log('NO-ANCHOR  ' + label); continue }
  fs.writeFileSync(path, original.replace(from, () => to))
  let failed
  try {
    const node = spawnSync(process.execPath, ['--test', 'test/*.spec.ts'], { cwd: root, encoding: 'utf8' })
    failed = Number(/ℹ fail (\d+)/.exec(node.stdout)?.[1] ?? (node.status === 0 ? 0 : -1))
    if (failed === 0 && file.startsWith('hooks/')) {
      const kit = spawnSync('claude plugin test .', { cwd: root, encoding: 'utf8', shell: true })
      failed = Number(/(\d+) fail/.exec(kit.stdout)?.[1] ?? (kit.status === 0 ? 0 : -1))
    }
  } finally {
    fs.writeFileSync(path, original)
  }
  console.log((failed !== 0 ? 'CAUGHT   ' : 'SURVIVED ') + label + ' (' + failed + ' failing)')
}
