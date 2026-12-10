import { readFileSync } from 'node:fs'

const commands = new Set(['open', 'see', 'shot', 'tap', 'type', 'swipe', 'key', 'wait'])

export function readSteps(file) {
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  let steps
  try {
    steps = JSON.parse(text)
  } catch (error) {
    throw new Error('Step file is not valid JSON', { cause: error })
  }
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 20) {
    throw Error('Step file must contain 1–20 steps')
  }
  for (const [index, step] of steps.entries()) {
    const number = index + 1
    if (!Array.isArray(step) || !step.length || step.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
      throw Error('Step ' + number + ' must be an array of command arguments')
    }
    const [command, ...args] = step
    if (!commands.has(command)) throw Error('Unsupported command in step ' + number + ': ' + command)
    if (args.some(arg => arg === '--device' || arg.startsWith('--device='))) {
      throw Error('Select the device for the whole run, outside step ' + number)
    }
  }
  return steps
}
