import { describe, expect, it } from 'vitest'
import { auditReport } from './dependency-audit-report.mjs'

const advisory = (severity: string, module: string, id: string, title: string) => ({
  module_name: module,
  severity,
  github_advisory_id: id,
  title,
  patched_versions: '>=2.0.0',
  findings: [{ version: '1.0.0', paths: [`.>parent>${module}`] }]
})

const audit = (counts: Record<string, number>, ...advisories: object[]) =>
  JSON.stringify({
    advisories: Object.fromEntries(advisories.map((entry, index) => [String(index), entry])),
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, ...counts },
      totalDependencies: 12
    }
  })

describe('auditReport', () => {
  it('fails for a high advisory and lists every level, most severe first', () => {
    const output = audit(
      { high: 1, low: 1 },
      advisory('low', 'alpha', 'GHSA-low', 'Low thing'),
      advisory('high', 'beta', 'GHSA-high', 'High thing')
    )

    expect(auditReport(output, 1)).toEqual({
      exitCode: 1,
      summary: [
        '## Dependency audit',
        '',
        'Full lockfile (production and dev): 0 critical, 1 high, 0 moderate, 1 low, 0 info; 12 dependencies.',
        '',
        '| Severity | Package | Installed | Patched | Advisory | Paths | Example path |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| high | beta | 1.0.0 | >=2.0.0 | GHSA-high: High thing | 1 | .>parent>beta |',
        '| low | alpha | 1.0.0 | >=2.0.0 | GHSA-low: Low thing | 1 | .>parent>alpha |',
        ''
      ].join('\n'),
      annotation: '::error title=Dependency audit::1 high or critical advisories; see the summary'
    })
  })

  it('reports moderate, low and info advisories without failing, though pnpm exited 1 for them', () => {
    const output = audit(
      { moderate: 1, info: 1 },
      advisory('info', 'gamma', 'GHSA-info', 'Info thing'),
      advisory('moderate', 'delta', 'GHSA-moderate', 'Moderate thing')
    )

    const report = auditReport(output, 1)

    expect(report.exitCode).toBe(0)
    expect(report.annotation).toBe(
      '::warning title=Dependency audit::2 moderate or lower advisories'
    )
    expect(report.summary).toContain(
      '| moderate | delta | 1.0.0 | >=2.0.0 | GHSA-moderate: Moderate thing | 1 | .>parent>delta |\n' +
        '| info | gamma | 1.0.0 | >=2.0.0 | GHSA-info: Info thing | 1 | .>parent>gamma |'
    )
  })

  it('fails apart from findings when the audit did not complete', () => {
    expect(
      auditReport('ERR_PNPM_AUDIT_BAD_RESPONSE Failed to request the audit endpoint', 1)
    ).toEqual({
      exitCode: 2,
      summary: '',
      annotation:
        '::error title=Dependency audit did not complete::pnpm audit (exit 1) did not produce a JSON report'
    })
    expect(auditReport('{"error":{"code":"ERR_PNPM_AUDIT_BAD_RESPONSE"}}', 1).annotation).toBe(
      '::error title=Dependency audit did not complete::pnpm audit (exit 1) returned no advisory counts'
    )
    expect(auditReport(audit({}), 1).annotation).toBe(
      '::error title=Dependency audit did not complete::pnpm audit exited 1 without findings'
    )
  })

  it('keeps registry text in its table cell', () => {
    const output = audit(
      { moderate: 1 },
      advisory('moderate', 'epsilon', 'GHSA-text', 'Split | cell\n<img src=x> on two lines')
    )

    expect(auditReport(output, 1).summary).toContain(
      '| GHSA-text: Split \\| cell &lt;img src=x> on two lines |'
    )
  })
})
