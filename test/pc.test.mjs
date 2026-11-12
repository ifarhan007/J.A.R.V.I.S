// The PC controls must stay a fixed list of named actions. These check the
// refusals — nothing here opens a window or touches the power state.
//
//   node --test test/

import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.JARVIS_PC_CONTROL = '1'
const { pcAction, openWebsite } = await import('../bridge/pc.mjs')

const refused = async (kind, value) => {
  const result = await pcAction(kind, value)
  assert.equal(result.ok, false, `${kind} ${JSON.stringify(value)} should be refused`)
}

test('only plain web addresses are opened', async () => {
  for (const url of [
    'file:///C:/Windows/win.ini',
    'ms-settings://privacy',
    'javascript://alert(1)',
    'C:\\Windows\\System32\\cmd.exe',
    'notepad',
    '',
  ]) {
    assert.equal((await openWebsite(url)).ok, false, `${JSON.stringify(url)} should be refused`)
  }
})

test('folders come from the fixed list, never a path', async () => {
  await refused('folder', 'C:/Windows/System32')
  await refused('folder', '..\\..\\Windows')
})

test('settings pages, power actions and kinds are all closed sets', async () => {
  await refused('settings', 'ms-settings:privacy & calc')
  await refused('power', 'format')
  await refused('power', 'shutdown /s /t 0')
  await refused('volume', 'max; calc')
  await refused('shell', 'calc.exe')
})

test('an application that is not installed is not run', async () => {
  await refused('app', 'zzz not a real app')
  await refused('app', '')
})
