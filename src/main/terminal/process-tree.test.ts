import { describe, expect, it } from 'vitest'
import { descendantsInListing, descendantsOf, processEntriesInListing } from './process-tree'

describe('descendantsInListing', () => {
  it('finds every process below the shell, however deep, and nothing else', () => {
    const listing = [
      '    1     0',
      ' 4100     1', // the shell
      ' 4101  4100', // a job
      ' 4102  4101', // the job's child, in another process group
      ' 4103  4102',
      ' 4104  4100',
      ' 5000     1', // another terminal's shell
      ' 5001  5000',
      ''
    ].join('\n')
    expect(descendantsInListing(listing, 4100)).toEqual([4101, 4104, 4102, 4103])
  })

  it('finds nothing for a shell without children or one already gone', () => {
    expect(descendantsInListing(' 4100     1\n 5001  5000\n', 4100)).toEqual([])
    expect(descendantsInListing('', 4100)).toEqual([])
  })

  it('keeps a session id from a three-column listing and skips malformed rows', () => {
    const entries = processEntriesInListing(
      [' 4100     1  4100', ' 4101  4100  4100', ' 4102     1  4101', 'broken', ''].join('\n')
    )
    expect(entries).toEqual([
      { pid: 4100, parent: 1, session: 4100 },
      { pid: 4101, parent: 4100, session: 4100 },
      { pid: 4102, parent: 1, session: 4101 }
    ])
    expect(descendantsOf(entries, 4100)).toEqual([4101])
  })
})
