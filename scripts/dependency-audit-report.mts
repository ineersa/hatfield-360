// Summarises `pnpm audit --json` for the weekly dependency-audit workflow: every level is listed; the run
// fails for high or critical advisories, and for an audit that did not complete.
// Usage: node scripts/dependency-audit-report.mts <audit.json> <pnpm audit exit status>
import { appendFileSync, readFileSync } from 'node:fs'

const LEVELS = ['critical', 'high', 'moderate', 'low', 'info']

type AuditReport = {
  /** 0: no high or critical advisory; 1: high or critical advisories; 2: the audit didn't complete. */
  exitCode: 0 | 1 | 2
  /** Markdown for the run summary; empty when the audit didn't complete. */
  summary: string
  /** A GitHub Actions annotation, or empty. */
  annotation: string
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {}

const count = (value: unknown): number => (typeof value === 'number' ? value : 0)

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Advisory text comes from the registry: keep it in one table cell. */
const cell = (text: unknown): string =>
  (typeof text === 'string' || typeof text === 'number' ? String(text) : '')
    .replaceAll(/[\r\n]+/g, ' ')
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')

const failed = (reason: string): AuditReport => ({
  exitCode: 2,
  summary: '',
  annotation: `::error title=Dependency audit did not complete::${reason}`
})

/** `output` is what `pnpm audit --json` printed, `status` its exit status. */
export function auditReport(output: string, status: number): AuditReport {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return failed(`pnpm audit (exit ${status}) did not produce a JSON report`)
  }
  const metadata = fields(fields(parsed)['metadata'])
  const vulnerabilities = metadata['vulnerabilities']
  if (typeof vulnerabilities !== 'object' || vulnerabilities === null) {
    return failed(`pnpm audit (exit ${status}) returned no advisory counts`)
  }
  const counts = fields(vulnerabilities)
  const total = LEVELS.reduce((sum, level) => sum + count(counts[level]), 0)
  // pnpm exits non-zero for findings; a non-zero exit without any is an error, not a clean result.
  if (status !== 0 && total === 0) return failed(`pnpm audit exited ${status} without findings`)

  const advisories = Object.values(fields(fields(parsed)['advisories']))
    .map(fields)
    .toSorted(
      (a, b) =>
        LEVELS.indexOf(cell(a['severity'])) - LEVELS.indexOf(cell(b['severity'])) ||
        cell(a['module_name']).localeCompare(cell(b['module_name']))
    )
  const totals = LEVELS.map((level) => `${count(counts[level])} ${level}`).join(', ')
  const lines = [
    '## Dependency audit',
    '',
    `Full lockfile (production and dev): ${totals}; ${cell(metadata['totalDependencies']) || '?'} dependencies.`,
    ''
  ]
  if (advisories.length > 0) {
    lines.push(
      '| Severity | Package | Installed | Patched | Advisory | Paths | Example path |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    )
    for (const advisory of advisories) {
      const findings = list(advisory['findings']).map(fields)
      const versions = [...new Set(findings.map((finding) => cell(finding['version'])))]
      const paths = [...new Set(findings.flatMap((finding) => list(finding['paths']).map(cell)))]
      const id = cell(advisory['github_advisory_id']) || cell(advisory['id'])
      lines.push(
        `| ${cell(advisory['severity'])} | ${cell(advisory['module_name'])} | ${versions.join(', ')} | ${cell(advisory['patched_versions'])} | ${id}: ${cell(advisory['title'])} | ${paths.length} | ${paths[0] ?? ''} |`
      )
    }
  }
  const summary = `${lines.join('\n')}\n`

  const severe = count(counts['critical']) + count(counts['high'])
  if (severe > 0) {
    return {
      exitCode: 1,
      summary,
      annotation: `::error title=Dependency audit::${severe} high or critical advisories; see the summary`
    }
  }
  return {
    exitCode: 0,
    summary,
    annotation:
      total > 0 ? `::warning title=Dependency audit::${total} moderate or lower advisories` : ''
  }
}

if (import.meta.main) {
  const [file, status] = process.argv.slice(2)
  if (file === undefined || status === undefined) {
    console.error('usage: dependency-audit-report.mts <audit.json> <pnpm audit exit status>')
    process.exit(2)
  }
  let output = ''
  try {
    output = readFileSync(file, 'utf8')
  } catch {
    // An unreadable report is an incomplete audit: auditReport says so.
  }
  const { exitCode, summary, annotation } = auditReport(output, Number(status))
  if (summary) {
    process.stdout.write(summary)
    const stepSummary = process.env['GITHUB_STEP_SUMMARY']
    if (stepSummary) appendFileSync(stepSummary, summary)
  }
  if (annotation) process.stdout.write(`${annotation}\n`)
  process.exit(exitCode)
}
