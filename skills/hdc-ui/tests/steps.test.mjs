import assert from 'node:assert/strict'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readSteps } from '../scripts/steps.mjs'

function withSteps(text, check) {
  const dir = mkdtempSync(join(tmpdir(), 'hdc-ui-steps-'))
  const file = join(dir, 'steps.json')
  try {
    writeFileSync(file, text, 'utf8')
    check(file)
  } finally {
    unlinkSync(file)
    rmdirSync(dir)
  }
}

test('reads UTF-8 steps in order and preserves argument values', () => {
  const steps = [
    ['open', '--bundle', 'com.dshm.dshclient'],
    ['type', '--name', '搜索会话', '--value', "中文 A'B"],
    ['see', '--find=--device'],
  ]
  withSteps('\uFEFF' + JSON.stringify(steps), file => assert.deepEqual(readSteps(file), steps))
})

test('rejects malformed steps before returning any commands', () => {
  const cases = [
    ['{', /valid JSON/],
    ['{}', /1–20/],
    ['[]', /1–20/],
    [JSON.stringify(Array.from({ length: 21 }, () => ['see'])), /1–20/],
    ['[["see"],["tap",42]]', /Step 2/],
    ['[[]]', /Step 1/],
    ['[["type","--value","bad\\u0000data"]]', /Step 1/],
  ]
  for (const [text, error] of cases) {
    withSteps(text, file => assert.throws(() => readSteps(file), error))
  }
})

test('rejects nested runs and device changes inside a run', () => {
  for (const command of ['run', 'devices', 'help', '--help', 'unexpected']) {
    withSteps(JSON.stringify([['see'], [command]]), file => assert.throws(() => readSteps(file), /command in step 2/))
  }
  for (const args of [['--device', 'another'], ['--device=another']]) {
    withSteps(JSON.stringify([['see'], ['tap', ...args]]), file => assert.throws(() => readSteps(file), /device for the whole run/))
  }
})
