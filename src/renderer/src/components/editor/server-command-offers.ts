import { isPlainObject } from '../../../../shared/plain-object'

type Message = Record<string, unknown>

/** The registration id of the commands a server offers in its `initialize` answer. */
export const STATIC_COMMANDS = 'initialize'

/** What a server's message changes about the commands it offers. */
export type CommandOffers = {
  /** Commands offered, by the registration that offers them. */
  registered: { id: string; commands: string[] }[]
  /** Registrations withdrawn, by id. */
  unregistered: string[]
}

const commandNames = (value: unknown): string[] =>
  isPlainObject(value) && Array.isArray(value['commands'])
    ? value['commands'].filter((name): name is string => typeof name === 'string')
    : []

const isCommandRegistration = (registration: unknown): boolean =>
  isPlainObject(registration) && registration['method'] === 'workspace/executeCommand'

const registrationId = (registration: unknown): string[] =>
  isPlainObject(registration) && typeof registration['id'] === 'string' ? [registration['id']] : []

/**
 * A server's message without the commands it offers, and what it offers or withdraws. The client
 * would register each command window-wide, which fails for a second server offering the same one,
 * so the page registers them once itself and runs each on the right server. `initializeId` is the
 * id of the client's `initialize` request, whose answer lists the server's own commands.
 */
export function takeCommandOffers(
  message: Message,
  initializeId: unknown
): { message: Message; offers: CommandOffers } {
  const { id, method, params, result } = message
  const none: CommandOffers = { registered: [], unregistered: [] }
  if (
    method === undefined &&
    id !== undefined &&
    id === initializeId &&
    isPlainObject(result) &&
    isPlainObject(result['capabilities'])
  ) {
    const { executeCommandProvider, ...capabilities } = result['capabilities']
    return {
      message: { ...message, result: { ...result, capabilities } },
      offers: {
        registered: [{ id: STATIC_COMMANDS, commands: commandNames(executeCommandProvider) }],
        unregistered: []
      }
    }
  }
  // LSP spells the unregistration list `unregisterations`.
  const key =
    method === 'client/registerCapability'
      ? 'registrations'
      : method === 'client/unregisterCapability'
        ? 'unregisterations'
        : null
  const listed: unknown = key !== null && isPlainObject(params) ? params[key] : undefined
  if (key === null || !isPlainObject(params) || !Array.isArray(listed)) {
    return { message, offers: none }
  }
  const taken = listed.filter(isCommandRegistration)
  const kept = listed.filter((each) => !isCommandRegistration(each))
  return {
    message: { ...message, params: { ...params, [key]: kept } },
    offers:
      key === 'registrations'
        ? {
            registered: taken.flatMap((each) =>
              registrationId(each).map((registration) => ({
                id: registration,
                commands: isPlainObject(each) ? commandNames(each['registerOptions']) : []
              }))
            ),
            unregistered: []
          }
        : { registered: [], unregistered: taken.flatMap(registrationId) }
  }
}
