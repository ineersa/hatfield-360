import { randomInt } from 'node:crypto'

const ANIMALS = [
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

/** Peer names like `heron-482`, each issued once while the app runs, so a stale name can't reach a newcomer. */
export class MailNames {
  readonly #byLaunch = new Map<string, string>()
  readonly #issued = new Set<string>()

  /** The launch's name, issuing a fresh one the first time. */
  of(launchId: string): string {
    const known = this.#byLaunch.get(launchId)
    if (known) return known
    const name = this.issue()
    this.#byLaunch.set(launchId, name)
    return name
  }

  /** A fresh name, for a worker before its launch exists. */
  issue(): string {
    let name: string
    do {
      name = `${ANIMALS[randomInt(ANIMALS.length)] ?? 'agent'}-${randomInt(100, 1000)}`
    } while (this.#issued.has(name))
    this.#issued.add(name)
    return name
  }

  /** A name kept for a closed worker, so nobody else is issued it. */
  reserve(name: string): void {
    this.#issued.add(name)
  }

  /** Gives a worker the name issued or kept for it. */
  assign(launchId: string, name: string): void {
    this.#issued.add(name)
    this.#byLaunch.set(launchId, name)
  }

  known(launchId: string): string | undefined {
    return this.#byLaunch.get(launchId)
  }

  release(launchId: string): void {
    this.#byLaunch.delete(launchId)
  }
}
