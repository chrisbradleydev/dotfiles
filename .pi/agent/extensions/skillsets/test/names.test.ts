import {expect, test} from 'bun:test'
import {NameSuggestions, randomName, uniqueName} from '../src/names.ts'

test('random names are two joined words that skillsets accept', () => {
  for (let i = 0; i < 500; i++)
    expect(randomName(new Set())).toMatch(/^[a-z]{5,40}$/)
})

test('a taken name gets a number', () => {
  expect(
    uniqueName('loudbeaver', new Set(['loudbeaver', 'loudbeaver-2'])),
  ).toBe('loudbeaver-3')
  const stuck = () => 0
  const only = randomName(new Set(), stuck)
  expect(randomName(new Set([only]), stuck)).toBe(`${only}-2`)
})

test('suggestions can step back to one you skipped', () => {
  const suggestions = new NameSuggestions(new Set())
  const first = suggestions.current
  const second = suggestions.next()
  expect(second).not.toBe(first)
  expect(suggestions.previous()).toBe(first)
  expect(suggestions.previous()).toBe(first)
  expect(suggestions.next()).toBe(second)
})
