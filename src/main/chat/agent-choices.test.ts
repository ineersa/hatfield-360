import { describe, expect, it } from 'vitest'
import type { ChatConfigOption } from '../../shared/chat-agent-api'
import { agentChoices, askableModel, choicesRefusal } from './agent-choices'

// Made-up markers in the shapes the credential filter knows.
const TOKEN = `ghp_${'A'.repeat(36)}`
const KEY = `sk-${'b'.repeat(24)}`

const choice = (value: string, name = value, description: string | null = null) => ({
  value,
  name,
  description
})

const option = (
  id: 'model' | 'effort',
  currentValue: string,
  options: ChatConfigOption['options']
): ChatConfigOption => ({ id, name: `Option ${TOKEN}`, currentValue, options })

const efforts = option('effort', 'high', [choice('low', 'Low'), choice('high', 'High')])

/** A read whose session first offered `models` and ended up on `options`. */
const read = (models: ChatConfigOption, options = [models, efforts]) => ({ models, options })

describe('agentChoices', () => {
  it('passes on only the ids and names of choices Settings could save, nothing shaped like a credential', () => {
    const models = option('model', 'acme/one', [
      choice('acme/one', 'One', 'https://files.example/x?sig=made-up-signature'),
      choice('acme/two', 'Authorization: Basic bWFkZTp1cA=='),
      choice('acme/three', `Three ${TOKEN}`),
      choice(`acme/${TOKEN}`, 'Four'),
      choice('', 'Five'),
      choice('not an id', 'Six'),
      choice('acme/one', 'One again')
    ])
    const levels = option('effort', KEY, [choice('low', 'Low'), choice(KEY, 'High')])
    expect(agentChoices('hatfield', read(models, [models, levels]), 'acme/one')).toEqual({
      ok: true,
      modelOffered: true,
      models: [
        { value: 'acme/one', name: 'One' },
        { value: 'acme/two', name: 'acme/two' },
        { value: 'acme/three', name: 'acme/three' }
      ],
      efforts: [{ value: 'low', name: 'Low' }]
    })
  })

  it('leaves out an id the provider’s own setting could not save', () => {
    const models = option('model', 'opus', [choice('opus', 'Opus'), choice('acme/one', 'One')])
    expect(agentChoices('claude', read(models), 'opus').models).toEqual([
      { value: 'opus', name: 'Opus' }
    ])
  })

  it('fails on a list without one usable model, without quoting it', () => {
    const models = option('model', TOKEN, [choice(TOKEN), choice('')])
    expect(agentChoices('hatfield', read(models), '')).toEqual({
      ok: false,
      error: 'Hatfield listed no models that Settings can use.',
      models: []
    })
  })

  it('keeps the models to choose from, but no efforts, when the session does not run on the offered one', () => {
    const models = option('model', 'opus', [choice('opus', 'Opus'), choice('haiku', 'Haiku')])
    const failed = {
      ok: false,
      error:
        "Claude Code didn't switch to the chosen model, so its reasoning efforts can't be listed. Choose another model or try again.",
      models: [
        { value: 'opus', name: 'Opus' },
        { value: 'haiku', name: 'Haiku' }
      ]
    }
    expect(agentChoices('claude', read(models), 'haiku')).toEqual(failed)
    // Even when the answer to the switch no longer lists any model.
    expect(agentChoices('claude', read(models, [efforts]), 'haiku')).toEqual(failed)
  })

  it('only says so of a model never offered, and gives the efforts of the agent’s own default', () => {
    const models = option('model', 'acme/two', [choice('acme/one'), choice('acme/two')])
    const listed = [
      { value: 'acme/one', name: 'acme/one' },
      { value: 'acme/two', name: 'acme/two' }
    ]
    for (const model of ['acme/gone', null])
      expect(agentChoices('hatfield', read(models), model)).toEqual({
        ok: true,
        modelOffered: false,
        models: listed,
        efforts: []
      })
    expect(agentChoices('hatfield', read(models), '')).toEqual({
      ok: true,
      modelOffered: true,
      models: listed,
      efforts: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' }
      ]
    })
  })
})

it('asks about no model shaped like a credential, nor about what stands in for one', () => {
  expect(askableModel('claude', TOKEN)).toBe(false)
  expect(askableModel('hatfield', `acme/${TOKEN}`)).toBe(false)
  expect(askableModel('claude', '(hidden)')).toBe(false)
  expect(askableModel('hatfield', '(hidden)')).toBe(false)
  expect(askableModel('claude', 'claude-opus-5-5[1m]')).toBe(true)
  expect(askableModel('hatfield', '')).toBe(true)
})

it('starts Claude Code for its choices only without arguments, which are not repeated', () => {
  const profile = { executable: 'claude', args: [], env: {} }
  expect(choicesRefusal('claude', profile)).toBeNull()
  const refusal = choicesRefusal('claude', { ...profile, args: ['--add-dir', `/tmp/${KEY}`] })
  expect(refusal).toMatch(/only for a launch profile without arguments/)
  expect(refusal).not.toContain('--add-dir')
  expect(refusal).not.toContain(KEY)
})

it('starts Hatfield for its choices through what runs it, not with a prompt, conversation or folder of its own', () => {
  const php = { executable: 'php', args: ['/opt/hatfield/hatfield.phar'], env: {} }
  expect(choicesRefusal('hatfield', php)).toBeNull()
  expect(
    choicesRefusal('hatfield', { ...php, args: [...php.args, '--profile', 'work'] })
  ).toBeNull()
  for (const own of [`--prompt=${KEY}`, '--resume=made-up', '--continue', '--cwd=/made/up']) {
    const refusal = choicesRefusal('hatfield', { ...php, args: [...php.args, own] })
    expect(refusal).toMatch(/whose arguments choose a prompt, conversation or folder/)
    expect(refusal).not.toContain(own)
  }
})
