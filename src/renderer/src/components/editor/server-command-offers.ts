import { isPlainObject } from '../../../../shared/plain-object'

type Message = Record<string, unknown>

const commandNames = (value: unknown): string[] =>
  isPlainObject(value) && Array.isArray(value['commands'])
    ? value['commands'].filter((name): name is string => typeof name === 'string')
    : []

const isCommandRegistration = (registration: unknown): boolean =>
  isPlainObject(registration) && registration['method'] === 'workspace/executeCommand'

/**
 * A server's message without the commands it offers, and those commands. The client would register
 * each window-wide, which fails for a second server offering the same one, so the page registers
 * them once itself and runs each on the right server.
 */
export function takeCommandOffers(message: Message): { message: Message; commands: string[] } {
  const { method, params, result } = message
  if (method === undefined && isPlainObject(result) && isPlainObject(result['capabilities'])) {
    const { executeCommandProvider, ...capabilities } = result['capabilities']
    return {
      message: { ...message, result: { ...result, capabilities } },
      commands: commandNames(executeCommandProvider)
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
  if (key !== null && isPlainObject(params) && Array.isArray(listed)) {
    const commands =
      key === 'registrations'
        ? listed
            .filter(isCommandRegistration)
            .flatMap((each) => (isPlainObject(each) ? commandNames(each['registerOptions']) : []))
        : []
    const kept = listed.filter((each) => !isCommandRegistration(each))
    return { message: { ...message, params: { ...params, [key]: kept } }, commands }
  }
  return { message, commands: [] }
}
