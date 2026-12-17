import { isDependencyFolder } from '../../shared/dependency-folders'
import type { IgnoreRule } from '../git/ignore-rules'

const inDependency = (path: string): boolean => path.split('/').some(isDependencyFolder)

/**
 * The ignore rules a PHP index leaves out of `root`: all but those naming a dependency folder or
 * read from a `.gitignore` inside one, so packages stay indexed (Go to Definition needs them).
 */
export const projectIgnoreRules = (root: string, rules: readonly IgnoreRule[]): IgnoreRule[] =>
  rules.filter(
    (rule) =>
      !inDependency(rule.pattern) &&
      !(rule.base.startsWith(`${root}/`) && inDependency(rule.base.slice(root.length + 1)))
  )
