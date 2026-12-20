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

describe('agentChoices', () => {
  it('passes on only the ids and names of choices Settings could save, nothing shaped like a credential', () => {
    const read = {
      offered: true,
      options: [
        option('model', 'acme/one', [
          choice('acme/one', 'One', 'https://files.example/x?sig=made-up-signature'),
          choice('acme/two', 'Authorization: Basic bWFkZTp1cA=='),
          choice('acme/three', `Three ${TOKEN}`),
          choice(`acme/${TOKEN}`, 'Four'),
          choice('', 'Five'),
          choice('not an id', 'Six'),
          choice('acme/one', 'One again')
        ]),
        option('effort', KEY, [choice('low', 'Low'), choice(KEY, 'High')])
      ]
    }
    expect(agentChoices('hatfield', read, 'acme/one')).toEqual({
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
    expect(
      agentChoices('claude', { offered: true, options: [models, efforts] }, 'opus').models
    ).toEqual([{ value: 'opus', name: 'Opus' }])
  })

  it('refuses a list without one usable model, without quoting it', () => {
    const models = option('model', TOKEN, [choice(TOKEN), choice('')])
    expect(() =>
      agentChoices('hatfield', { offered: false, options: [models, efforts] }, '')
    ).toThrow(/^Hatfield listed no models that Settings can use\.$/)
  })

  it('refuses an offered model the session does not run on, and only says so of one never offered', () => {
    const options = [option('model', 'acme/two', [choice('acme/one'), choice('acme/two')]), efforts]
    expect(() => agentChoices('hatfield', { offered: true, options }, 'acme/one')).toThrow(
      /^Hatfield didn't switch to the chosen model/
    )
    const models = [
      { value: 'acme/one', name: 'acme/one' },
      { value: 'acme/two', name: 'acme/two' }
    ]
    expect(agentChoices('hatfield', { offered: false, options }, 'acme/gone')).toEqual({
      modelOffered: false,
      models,
      efforts: []
    })
    // The agent's own default: whatever it runs on, the efforts are that model's.
    expect(agentChoices('hatfield', { offered: false, options }, '')).toEqual({
      modelOffered: true,
      models,
      efforts: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' }
      ]
    })
  })
})

it('asks about no model shaped like a credential, though settings.json may hold one', () => {
  expect(askableModel('claude', TOKEN)).toBe(false)
  expect(askableModel('hatfield', `acme/${TOKEN}`)).toBe(false)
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
  expect(choicesRefusal('hatfield', { ...profile, args: ['--profile', 'work'] })).toBeNull()
})
