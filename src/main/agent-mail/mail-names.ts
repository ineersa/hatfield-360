import { randomInt } from 'node:crypto'
import type { PeerNamesStore, SavedPeerNames } from './peer-names-file'

export const ANIMALS = [
  'otter',
  'heron',
  'wren',
  'lynx',
  'marten',
  'finch',
  'badger',
  'plover',
  'stoat',
  'ibis',
  'vole',
  'kestrel',
  'newt',
  'egret',
  'puffin',
  'hare',
  'tern',
  'bison',
  'raven',
  'gecko',
  'mole',
  'lark',
  'okapi',
  'swift',
  'yak',
  'crane',
  'dingo',
  'quail',
  'tapir',
  'shrew',
  'falcon',
  'osprey',
  'condor',
  'magpie',
  'robin',
  'sparrow',
  'swallow',
  'pelican',
  'stork',
  'bittern',
  'curlew',
  'dunlin',
  'gannet',
  'petrel',
  'albatross',
  'toucan',
  'hornbill',
  'cassowary',
  'emu',
  'kiwi',
  'beaver',
  'marmot',
  'lemming',
  'hamster',
  'gopher',
  'pika',
  'ferret',
  'mink',
  'weasel',
  'wolverine',
  'coyote',
  'jackal',
  'fox',
  'lemur',
  'gibbon',
  'tamarin',
  'sloth',
  'armadillo',
  'pangolin',
  'aardvark',
  'koala',
  'wombat',
  'wallaby',
  'numbat',
  'quokka',
  'possum',
  'ocelot',
  'serval',
  'caracal',
  'cheetah',
  'jaguar',
  'puma',
  'panther',
  'leopard',
  'civet',
  'meerkat',
  'mongoose',
  'hyena',
  'zebra',
  'gazelle',
  'impala',
  'kudu',
  'eland',
  'oryx',
  'ibex',
  'chamois',
  'moose',
  'elk',
  'caribou',
  'walrus',
  'seal',
  'manatee',
  'dolphin',
  'narwhal',
  'orca',
  'beluga',
  'axolotl',
  'salamander',
  'iguana',
  'tortoise'
]

const MAX_CONVERSATIONS = 2_000
const MAX_ISSUED = 50_000
const NUMBER_MIN = 100
const NUMBER_COUNT = 900
const NAME_SPACE = ANIMALS.length * NUMBER_COUNT

type ProtectedEntries = {
  names: ReadonlySet<string>
  conversations: ReadonlySet<string>
}

/** Peer names like `heron-482`, bound to their conversation across restarts and never reused for another conversation. */
export class MailNames {
  readonly #byLaunch = new Map<string, string>()
  readonly #holder = new Map<string, string>()
  /** Names reserved by an in-flight worker launch before its launch ID exists. */
  readonly #inFlight = new Set<string>()
  /** Oldest active first, newest active last. */
  readonly #byConversation = new Map<string, string>()
  readonly #conversationOfName = new Map<string, string>()
  /** Oldest issued first, newest issued last. */
  readonly #issued = new Set<string>()
  #latestConversation: string | undefined
  #store: PeerNamesStore | undefined
  #protected: (() => ProtectedEntries) | undefined
  #writable = true
  #saving: Promise<void> = Promise.resolve()

  constructor(options: { store?: PeerNamesStore; protected?: () => ProtectedEntries } = {}) {
    this.#store = options.store
    this.#protected = options.protected
  }

  use(store: PeerNamesStore): void {
    this.#store = store
    this.#writable = true
  }

  protect(fn: () => ProtectedEntries): void {
    this.#protected = fn
  }

  async load(): Promise<void> {
    if (!this.#store) return
    let saved: SavedPeerNames
    try {
      saved = await this.#store.load()
    } catch (error) {
      this.#writable = false
      throw error
    }
    for (const name of saved.issued.toReversed()) this.#addIssued(name)
    for (const { conversation, name } of saved.conversations.toReversed()) {
      this.#setConversation(conversation, name)
      if (!this.#issued.has(name)) this.#addIssued(name)
    }
  }

  /** Resolves once every change so far is saved. */
  saved(): Promise<void> {
    return this.#saving
  }

  /** The launch's name, issuing a fresh one the first time. */
  of(launchId: string): string {
    const known = this.#byLaunch.get(launchId)
    if (known) return known
    const name = this.issue()
    this.#bindLaunch(launchId, name)
    return name
  }

  /** A fresh name, for a worker before its launch exists. */
  issue(): string {
    const name = this.#pickFresh()
    this.#addIssued(name)
    this.#trim()
    this.#persist()
    return name
  }

  /** A name kept for a closed worker, so nobody else is issued it. */
  reserve(name: string): void {
    if (this.#issued.has(name)) return
    this.#addIssued(name)
    this.#trim()
    this.#persist()
  }

  /** Gives a worker the name issued or kept for it. */
  assign(launchId: string, name: string): void {
    this.#bindLaunch(launchId, name)
    if (this.#issued.has(name)) return
    this.#addIssued(name)
    this.#trim()
    this.#persist()
  }

  /** Whether any live pane or in-flight worker launch currently holds `name`. */
  isHeld(name: string): boolean {
    return this.#holder.has(name) || this.#inFlight.has(name)
  }

  /** The saved name of a conversation when no live or in-flight launch currently holds it. */
  forConversation(conversation: string): string | undefined {
    const saved = this.#byConversation.get(conversation)
    return saved !== undefined && !this.isHeld(saved) ? saved : undefined
  }

  /** Marks a name in use while a worker launch is in flight so a concurrent reopen cannot also take it. */
  hold(name: string): () => void {
    this.#inFlight.add(name)
    return () => {
      this.#inFlight.delete(name)
    }
  }

  /** Binds a reopened or restored launch to its conversation's saved name, or a fresh unique one if another live pane holds it. */
  reopen(launchId: string, conversation: string): string {
    const existing = this.#byLaunch.get(launchId)
    if (existing !== undefined) return existing
    const saved = this.#byConversation.get(conversation)
    if (saved !== undefined) {
      if (!this.isHeld(saved)) {
        this.#bindLaunch(launchId, saved)
        if (this.#latestConversation !== conversation) {
          this.#touchConversation(conversation, saved)
          this.#persist()
        }
        return saved
      }
      // Two concurrent panes for one conversation: keep the saved mapping for the first and issue a fresh name for the second.
      const fresh = this.issue()
      this.#bindLaunch(launchId, fresh)
      return fresh
    }
    const fresh = this.#pickFresh()
    this.#bindLaunch(launchId, fresh)
    this.#setConversation(conversation, fresh)
    this.#addIssued(fresh)
    this.#trim()
    this.#persist()
    return fresh
  }

  /** Records a live launch's reported conversation without renaming an already-named live pane or binding one name to two conversations. */
  observeConversation(launchId: string, conversation: string): string {
    const existing = this.#byLaunch.get(launchId)
    if (existing === undefined) return this.reopen(launchId, conversation)
    if (this.#byConversation.get(conversation) === existing) return existing
    if (this.#byConversation.has(conversation) || this.#conversationOfName.has(existing))
      return existing
    this.#setConversation(conversation, existing)
    this.#addIssued(existing)
    this.#trim()
    this.#persist()
    return existing
  }

  /** Moves a worker name's saved binding to its current conversation, keeping any displaced names reserved in `issued`. */
  rebind(conversation: string, name: string): void {
    if (this.#byConversation.get(conversation) === name) {
      if (this.#latestConversation !== conversation) {
        this.#touchConversation(conversation, name)
        this.#persist()
      }
      return
    }
    this.#rebindConversation(conversation, name)
    this.#addIssued(name)
    this.#trim()
    this.#persist()
  }

  /** Seeds worker names and worker conversations loaded from saved worker records (newest first). */
  seed(records: readonly { conversation?: string; name: string }[]): void {
    let changed = false
    for (const { conversation, name } of records.toReversed()) {
      if (!this.#issued.has(name)) {
        this.#addIssued(name)
        changed = true
      }
      if (conversation !== undefined && this.#byConversation.get(conversation) !== name) {
        this.#rebindConversation(conversation, name)
        changed = true
      }
    }
    if (!changed) return
    this.#trim()
    this.#persist()
  }

  known(launchId: string): string | undefined {
    return this.#byLaunch.get(launchId)
  }

  release(launchId: string): void {
    const name = this.#byLaunch.get(launchId)
    this.#byLaunch.delete(launchId)
    if (name !== undefined && this.#holder.get(name) === launchId) this.#holder.delete(name)
  }

  #bindLaunch(launchId: string, name: string): void {
    const previous = this.#byLaunch.get(launchId)
    if (previous !== undefined && previous !== name && this.#holder.get(previous) === launchId)
      this.#holder.delete(previous)
    this.#byLaunch.set(launchId, name)
    this.#holder.set(name, launchId)
  }

  #rebindConversation(conversation: string, name: string): void {
    const previousConversation = this.#conversationOfName.get(name)
    if (previousConversation !== undefined) {
      this.#byConversation.delete(previousConversation)
      if (this.#latestConversation === previousConversation) this.#latestConversation = undefined
    }
    const previousName = this.#byConversation.get(conversation)
    if (previousName !== undefined) this.#conversationOfName.delete(previousName)
    this.#setConversation(conversation, name)
  }

  #setConversation(conversation: string, name: string): void {
    this.#byConversation.delete(conversation)
    this.#byConversation.set(conversation, name)
    this.#conversationOfName.set(name, conversation)
    this.#latestConversation = conversation
  }

  #touchConversation(conversation: string, name: string): void {
    this.#byConversation.delete(conversation)
    this.#byConversation.set(conversation, name)
    this.#latestConversation = conversation
  }

  #addIssued(name: string): void {
    this.#issued.delete(name)
    this.#issued.add(name)
  }

  #pickFresh(): string {
    if (this.#issued.size >= NAME_SPACE) this.#trimIssued(this.#protected?.().names)
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = `${ANIMALS[randomInt(ANIMALS.length)] ?? 'agent'}-${randomInt(NUMBER_MIN, NUMBER_MIN + NUMBER_COUNT)}`
      if (!this.#issued.has(candidate)) return candidate
    }
    const start = randomInt(NAME_SPACE)
    for (let offset = 0; offset < NAME_SPACE; offset++) {
      const index = (start + offset) % NAME_SPACE
      const animal = ANIMALS[Math.floor(index / NUMBER_COUNT)] ?? 'agent'
      const candidate = `${animal}-${NUMBER_MIN + (index % NUMBER_COUNT)}`
      if (!this.#issued.has(candidate)) return candidate
    }
    let suffix = NUMBER_MIN + NUMBER_COUNT
    while (true) {
      const candidate = `${ANIMALS[randomInt(ANIMALS.length)] ?? 'agent'}-${suffix}`
      if (!this.#issued.has(candidate)) return candidate
      suffix++
    }
  }

  #trim(): void {
    const kept = this.#protected?.()
    if (this.#byConversation.size > MAX_CONVERSATIONS) {
      for (const [conversation, name] of this.#byConversation) {
        if (this.#byConversation.size <= MAX_CONVERSATIONS) break
        if (this.isHeld(name) || kept?.names.has(name) || kept?.conversations.has(conversation))
          continue
        this.#byConversation.delete(conversation)
        this.#conversationOfName.delete(name)
        if (this.#latestConversation === conversation) this.#latestConversation = undefined
      }
    }
    this.#trimIssued(kept?.names)
  }

  #trimIssued(protectedNames?: ReadonlySet<string>): void {
    if (this.#issued.size <= MAX_ISSUED) return
    for (const name of this.#issued) {
      if (this.#issued.size <= MAX_ISSUED) break
      if (this.#conversationOfName.has(name) || this.isHeld(name) || protectedNames?.has(name))
        continue
      this.#issued.delete(name)
    }
  }

  #persist(): void {
    if (!this.#store || !this.#writable) return
    const store = this.#store
    const data: SavedPeerNames = {
      conversations: [...this.#byConversation]
        .toReversed()
        .map(([conversation, name]) => ({ conversation, name })),
      issued: [...this.#issued].toReversed()
    }
    this.#saving = this.#saving
      .then(() => store.save(data))
      .catch((error: unknown) => console.error('Saving peer names failed:', error))
  }
}
