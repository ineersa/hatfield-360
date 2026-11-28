/** Output a program writes before its confirmation prompt; past it the prompt is no longer looked for. */
const WATCH_BYTES = 512 * 1024
const TAIL_CHARS = 16 * 1024

const ESC = 0x1b
const BEL = 0x07

/** The printable characters of terminal output: no escape sequences, controls or whitespace, since TUIs place words with cursor moves. */
function visible(text: string): string {
  let out = ''
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code === ESC) {
      const kind = text[index + 1]
      index++
      if (kind === '[') {
        // CSI: parameters and intermediates, then one final byte from @ to ~.
        while (index + 1 < text.length && !/[@-~]/.test(text[index + 1] ?? '')) index++
        index++
      } else if (kind === ']') {
        // OSC: ends with BEL or ESC \.
        while (index + 1 < text.length) {
          index++
          if (text.charCodeAt(index) === BEL) break
          if (text.charCodeAt(index) === ESC && text[index + 1] === '\\') {
            index++
            break
          }
        }
      }
      continue
    }
    if (code > 0x20 && code !== 0x7f) out += text[index]
  }
  return out
}

/**
 * Watches a program's first output for a prompt option, by its text, so the caller can answer it once.
 * Text is compared without escapes or whitespace, since a TUI may draw it in pieces.
 */
export class StartupConfirmation {
  readonly #option: string
  #tail = ''
  #seen = 0
  #done = false

  constructor(option: string) {
    this.#option = visible(option)
  }

  /** True once, on the chunk that completes the option's text. */
  feed(chunk: string): boolean {
    if (this.#done) return false
    this.#seen += chunk.length
    this.#tail = (this.#tail + chunk).slice(-TAIL_CHARS)
    if (visible(this.#tail).includes(this.#option)) {
      this.#done = true
      return true
    }
    if (this.#seen > WATCH_BYTES) this.#done = true
    return false
  }
}
