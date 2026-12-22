function globToRegExp(glob: string): RegExp {
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${source}$`)
}

export function isEnabled(patterns: string[], skill: string): boolean {
  let enabled = false
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!')
    if (globToRegExp(negated ? pattern.slice(1) : pattern).test(skill)) {
      enabled = !negated
    }
  }
  return enabled
}

export function setEnabled(
  patterns: string[],
  skill: string,
  enabled: boolean,
): string[] {
  const others = patterns.filter(p => p !== skill && p !== `!${skill}`)
  if (isEnabled(others, skill) === enabled) return others
  return [...others, enabled ? skill : `!${skill}`]
}

export function namedSkills(patterns: string[]): string[] {
  return patterns.filter(p => !/^!|[*?]/.test(p))
}
