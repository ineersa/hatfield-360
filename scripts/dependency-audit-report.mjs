// Summarises `pnpm audit --json` for the weekly dependency-audit workflow: every level is listed; the run
// fails for high or critical advisories, and for an audit that did not complete.
// Usage: node scripts/dependency-audit-report.mjs <audit.json> <pnpm audit exit status>
import { appendFileSync, readFileSync } from 'node:fs'

const LEVELS = ['critical', 'high', 'moderate', 'low', 'info']

const [file, status] = process.argv.slice(2)
if (file === undefined || status === undefined) {
  console.error('usage: dependency-audit-report.mjs <audit.json> <pnpm audit exit status>')
  process.exit(2)
}

/** @param {string} line */
const print = (line) => process.stdout.write(`${line}\n`)

/** @param {string} reason */
function auditFailed(reason) {
  print(`::error title=Dependency audit did not complete::${reason}`)
  process.exit(2)
}

let report
try {
  report = JSON.parse(readFileSync(file, 'utf8'))
} catch {
  auditFailed(`pnpm audit (exit ${status}) did not produce a JSON report`)
}
const counts = report?.metadata?.vulnerabilities
if (typeof counts !== 'object' || counts === null) {
  auditFailed(`pnpm audit (exit ${status}) returned no advisory counts`)
}
const total = LEVELS.reduce((sum, level) => sum + (Number(counts[level]) || 0), 0)
// pnpm exits non-zero for findings; a non-zero exit without any is an error, not a clean result.
if (status !== '0' && total === 0) auditFailed(`pnpm audit exited ${status} without findings`)

/** Advisory text comes from the registry: keep it on one table cell. @param {unknown} text */
const cell = (text) =>
  (typeof text === 'string' || typeof text === 'number' ? String(text) : '')
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')

const advisories = Object.values(report.advisories ?? {}).toSorted(
  (a, b) =>
    LEVELS.indexOf(a.severity) - LEVELS.indexOf(b.severity) ||
    String(a.module_name).localeCompare(String(b.module_name))
)
const lines = [
  '## Dependency audit',
  '',
  `Full lockfile (production and dev): ${LEVELS.map((level) => `${Number(counts[level]) || 0} ${level}`).join(', ')}; ${report.metadata.totalDependencies ?? '?'} dependencies.`,
  ''
]
if (advisories.length > 0) {
  lines.push(
    '| Severity | Package | Installed | Patched | Advisory | Paths | Example path |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  )
  for (const advisory of advisories) {
    const findings = Array.isArray(advisory.findings) ? advisory.findings : []
    const versions = [...new Set(findings.map((finding) => finding.version))].join(', ')
    const paths = [...new Set(findings.flatMap((finding) => finding.paths ?? []))]
    const id = advisory.github_advisory_id ?? advisory.id
    lines.push(
      `| ${cell(advisory.severity)} | ${cell(advisory.module_name)} | ${cell(versions)} | ${cell(advisory.patched_versions)} | ${cell(id)}: ${cell(advisory.title)} | ${paths.length} | ${cell(paths[0])} |`
    )
  }
}
const summary = `${lines.join('\n')}\n`
print(summary)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)

const severe = (Number(counts.critical) || 0) + (Number(counts.high) || 0)
if (severe > 0) {
  print(`::error title=Dependency audit::${severe} high or critical advisories; see the summary`)
  process.exit(1)
}
if (total > 0) print(`::warning title=Dependency audit::${total} moderate or lower advisories`)
