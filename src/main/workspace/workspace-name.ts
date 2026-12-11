import { randomInt } from 'node:crypto'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ANIMALS } from '../agent-mail/mail-names'
import { EMPTY_WORKSPACE_DOCUMENT, serializeWorkspaceDocument } from './workspace-document'
import { WORKSPACE_FILE_EXTENSION } from './workspace-file'

const ADJECTIVES = [
  'amber',
  'bright',
  'brisk',
  'calm',
  'cedar',
  'clear',
  'cobalt',
  'copper',
  'coral',
  'crisp',
  'dawn',
  'dusk',
  'fern',
  'flint',
  'frost',
  'gentle',
  'gilded',
  'golden',
  'harbor',
  'hazel',
  'hollow',
  'indigo',
  'ivory',
  'jade',
  'keen',
  'kind',
  'lively',
  'lunar',
  'maple',
  'meadow',
  'mellow',
  'misty',
  'mossy',
  'nimble',
  'noble',
  'ochre',
  'olive',
  'opal',
  'pebble',
  'pine',
  'placid',
  'plain',
  'quiet',
  'rapid',
  'river',
  'russet',
  'rustic',
  'sage',
  'sandy',
  'scarlet',
  'serene',
  'shady',
  'silver',
  'sleek',
  'smooth',
  'snowy',
  'solar',
  'solid',
  'steady',
  'still',
  'stony',
  'sunny',
  'swift',
  'tawny',
  'teal',
  'timber',
  'velvet',
  'verdant',
  'vivid',
  'warm',
  'wild',
  'willow',
  'windy',
  'winter',
  'witty',
  'wooden'
] as const

const RANDOM_ATTEMPTS = 32

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

async function existingFileNames(directory: string): Promise<Set<string>> {
  try {
    const names = await readdir(directory)
    return new Set(names.map((name) => name.toLowerCase()))
  } catch {
    return new Set()
  }
}

async function tryCreateFile(
  directory: string,
  name: string,
  content: string,
  existing: Set<string>
): Promise<{ file: string; name: string } | null> {
  const fileName = `${name}${WORKSPACE_FILE_EXTENSION}`
  const normalized = fileName.toLowerCase()
  if (existing.has(normalized)) return null
  const file = join(directory, fileName)
  try {
    await writeFile(file, content, { flag: 'wx' })
    return { file, name }
  } catch (error) {
    if (hasCode(error, 'EEXIST')) {
      existing.add(normalized)
      return null
    }
    throw error
  }
}

/**
 * Creates a new empty workspace file in `workspacesDir` with a unique readable `<adjective>-<animal>`
 * name (adding a numeric suffix only when every pair is taken), never overwriting an existing file.
 */
export async function createGeneratedWorkspaceFile(
  workspacesDir: string,
  options?: { adjectives?: readonly string[]; animals?: readonly string[] }
): Promise<{ file: string; name: string }> {
  const adjectives = options?.adjectives ?? ADJECTIVES
  const animals = options?.animals ?? ANIMALS
  if (adjectives.length === 0 || animals.length === 0) {
    throw new Error('Workspace name word lists must not be empty')
  }

  await mkdir(workspacesDir, { recursive: true })
  const existing = await existingFileNames(workspacesDir)
  const content = serializeWorkspaceDocument(EMPTY_WORKSPACE_DOCUMENT)
  const pairCount = adjectives.length * animals.length

  for (let attempt = 0; attempt < RANDOM_ATTEMPTS; attempt++) {
    const adjective = adjectives[randomInt(adjectives.length)]
    const animal = animals[randomInt(animals.length)]
    if (adjective === undefined || animal === undefined) continue
    const created = await tryCreateFile(workspacesDir, `${adjective}-${animal}`, content, existing)
    if (created !== null) return created
  }

  const start = randomInt(pairCount)
  for (let offset = 0; offset < pairCount; offset++) {
    const index = (start + offset) % pairCount
    const adjective = adjectives[Math.floor(index / animals.length)]
    const animal = animals[index % animals.length]
    if (adjective === undefined || animal === undefined) continue
    const created = await tryCreateFile(workspacesDir, `${adjective}-${animal}`, content, existing)
    if (created !== null) return created
  }

  const baseAdjective = adjectives[randomInt(adjectives.length)] ?? 'calm'
  const baseAnimal = animals[randomInt(animals.length)] ?? 'otter'
  for (let suffix = 2; ; suffix++) {
    const created = await tryCreateFile(
      workspacesDir,
      `${baseAdjective}-${baseAnimal}-${suffix}`,
      content,
      existing
    )
    if (created !== null) return created
  }
}
