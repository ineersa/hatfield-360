import { describe, expect, it } from 'vitest'
import {
  addIdentities,
  escalationSteps,
  identityKey,
  initialSteps,
  isManagedHatfieldWorker,
  needsGenericRootHangup,
  rootTree,
  terminationBudgetMs,
  treeEvidence
} from './terminal-shutdown'

const ROOT = { pid: 4200, startTicks: '100' }
const CHILD = { pid: 4201, startTicks: '101' }
const LATE = { pid: 4202, startTicks: '102' }

describe('terminal shutdown', () => {
  it('recognizes only explicit managed Hatfield worker launches on Linux', () => {
    expect(isManagedHatfieldWorker('hatfield', true, false, 'linux')).toBe(true)
    expect(isManagedHatfieldWorker('hatfield', false, false, 'linux')).toBe(false)
    expect(isManagedHatfieldWorker('hatfield', true, true, 'linux')).toBe(false)
    expect(isManagedHatfieldWorker('claude', true, false, 'linux')).toBe(false)
    expect(isManagedHatfieldWorker('hatfield', true, false, 'darwin')).toBe(false)
    expect(isManagedHatfieldWorker('hatfield', true, false, 'win32')).toBe(false)
  })

  it('asks a verified managed Hatfield root to shut down before touching its PTY', () => {
    expect(
      initialSteps({
        mode: 'managed-hatfield',
        rootPid: ROOT.pid,
        jobs: [CHILD.pid],
        alive: new Set([ROOT.pid, CHILD.pid])
      })
    ).toEqual([{ kind: 'resume' }, { kind: 'signal', pid: ROOT.pid, signal: 'SIGTERM' }])
    expect(
      initialSteps({
        mode: 'managed-hatfield',
        rootPid: ROOT.pid,
        jobs: [CHILD.pid],
        alive: new Set([CHILD.pid])
      })
    ).toEqual([{ kind: 'resume' }])
    expect(terminationBudgetMs('managed-hatfield')).toBe(10_000)
  })

  it('keeps generic terminals on the SIGHUP path', () => {
    expect(
      initialSteps({
        mode: 'generic',
        rootPid: ROOT.pid,
        jobs: [CHILD.pid],
        alive: new Set([ROOT.pid, CHILD.pid])
      })
    ).toEqual([
      { kind: 'resume' },
      { kind: 'kill-pty', signal: 'SIGHUP' },
      { kind: 'signal', pid: CHILD.pid, signal: 'SIGHUP' }
    ])
    expect(terminationBudgetMs('generic')).toBe(1500)
    expect(needsGenericRootHangup('exited')).toBe(false)
    expect(needsGenericRootHangup('alive')).toBe(true)
    expect(needsGenericRootHangup('unknown')).toBe(true)
  })

  it('certifies exit only after a complete scan and every pinned identity exited', () => {
    const tree = addIdentities(rootTree(ROOT), [CHILD])
    const finished = treeEvidence(
      tree,
      new Map([
        [identityKey(ROOT), 'exited'],
        [identityKey(CHILD), 'exited']
      ])
    )
    expect(finished.exited).toBe(true)
    expect(finished.alive).toEqual([])
    expect(
      escalationSteps({
        mode: 'managed-hatfield',
        rootPid: ROOT.pid,
        jobs: [ROOT.pid, CHILD.pid],
        alive: new Set(),
        rootExited: true,
        unix: true
      })
    ).toEqual([])
  })

  it('does not certify exit from a late descendant or an incomplete tree', () => {
    const tree = addIdentities(rootTree(ROOT), [CHILD])
    const late = addIdentities(tree, [LATE])
    const lateEvidence = treeEvidence(
      late,
      new Map([
        [identityKey(ROOT), 'exited'],
        [identityKey(CHILD), 'exited'],
        [identityKey(LATE), 'alive']
      ])
    )
    expect(lateEvidence.exited).toBe(false)
    expect(lateEvidence.alive).toEqual([LATE])
    const incomplete = addIdentities(late, undefined)
    expect(
      treeEvidence(
        addIdentities(incomplete, []),
        new Map([
          [identityKey(ROOT), 'exited'],
          [identityKey(CHILD), 'exited'],
          [identityKey(LATE), 'exited']
        ])
      ).exited
    ).toBe(false)
    const unknown = treeEvidence(
      tree,
      new Map([
        [identityKey(ROOT), 'exited'],
        [identityKey(CHILD), 'unknown']
      ])
    )
    expect(unknown.exited).toBe(false)
    expect(unknown.tree.incomplete).toBe(true)
    expect(
      treeEvidence(
        unknown.tree,
        new Map([
          [identityKey(ROOT), 'exited'],
          [identityKey(CHILD), 'exited']
        ])
      ).exited
    ).toBe(false)
    const reused = addIdentities(rootTree(ROOT), [{ pid: ROOT.pid, startTicks: '200' }])
    expect(reused.identities).toEqual([ROOT, { pid: ROOT.pid, startTicks: '200' }])
    expect(
      treeEvidence(
        reused,
        new Map([
          [identityKey(ROOT), 'exited'],
          [identityKey({ pid: ROOT.pid, startTicks: '200' }), 'alive']
        ])
      ).exited
    ).toBe(false)
  })

  it('escalates only verified alive survivors after the budget', () => {
    const tree = addIdentities(addIdentities(rootTree(ROOT), [CHILD]), [LATE])
    const evidence = treeEvidence(
      tree,
      new Map([
        [identityKey(ROOT), 'alive'],
        [identityKey(CHILD), 'exited'],
        [identityKey(LATE), 'alive']
      ])
    )
    expect(
      escalationSteps({
        mode: 'managed-hatfield',
        rootPid: ROOT.pid,
        jobs: [ROOT.pid, CHILD.pid, LATE.pid],
        alive: new Set(evidence.alive.map((each) => each.pid)),
        rootExited: false,
        unix: true
      })
    ).toEqual([
      { kind: 'signal', pid: ROOT.pid, signal: 'SIGKILL' },
      { kind: 'signal', pid: LATE.pid, signal: 'SIGKILL' }
    ])
    expect(
      escalationSteps({
        mode: 'generic',
        rootPid: 5200,
        jobs: [5201, 5202],
        alive: new Set([5202]),
        rootExited: false,
        unix: true
      })
    ).toEqual([
      { kind: 'signal', pid: 5202, signal: 'SIGKILL' },
      { kind: 'signal', pid: -5200, signal: 'SIGKILL' },
      { kind: 'kill-pty', signal: 'SIGKILL' }
    ])
  })
})
