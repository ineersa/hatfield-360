import {
  CHAT_IMAGE_CAP,
  CHAT_IMAGE_MAX_BASE64,
  CHAT_IMAGE_TOO_LARGE,
  CHAT_IMAGE_TYPES,
  CHAT_PROMPT_IMAGES_MAX_BASE64,
  CHAT_PROMPT_IMAGES_TOO_LARGE,
  type ChatImage,
  type ChatImageType,
  type ChatPrompt
} from '../../shared/chat-agent-api'
import { isPlainObject } from '../../shared/plain-object'

/** Prompts past this are refused; a chat message is typed, not a pasted file. */
const PROMPT_CAP = 100_000

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const startsWith = (bytes: Buffer, prefix: string, at = 0): boolean =>
  bytes.subarray(at, at + prefix.length).equals(Buffer.from(prefix, 'latin1'))

/** What each type's file starts with; the type is read from the bytes, not the file's name. */
const SIGNATURES: Record<ChatImageType, (bytes: Buffer) => boolean> = {
  'image/png': (bytes) => startsWith(bytes, '\x89PNG\r\n\x1a\n'),
  'image/jpeg': (bytes) => startsWith(bytes, '\xff\xd8\xff'),
  'image/gif': (bytes) => startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a'),
  'image/webp': (bytes) => startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)
}

function image(value: unknown): ChatImage {
  if (!isPlainObject(value)) throw new Error('Expected an image')
  const { data } = value
  if (typeof data !== 'string' || data.length % 4 !== 0 || !BASE64.test(data))
    throw new Error('Expected an image')
  // Claude counts the base64 text against its limit; checked before decoding anything.
  if (data.length > CHAT_IMAGE_MAX_BASE64) throw new Error(CHAT_IMAGE_TOO_LARGE)
  const bytes = Buffer.from(data, 'base64')
  const mediaType = CHAT_IMAGE_TYPES.find((type) => SIGNATURES[type](bytes))
  if (!mediaType) throw new Error('Only PNG, JPEG, GIF and WebP images can be sent.')
  return { mediaType, data }
}

/** A prompt from the renderer, checked: text, images or both, within their limits. */
export function chatPrompt(value: unknown): ChatPrompt {
  if (!isPlainObject(value)) throw new Error('Expected a message')
  const { text, images } = value
  if (typeof text !== 'string' || text.length > PROMPT_CAP) throw new Error('Expected a message')
  if (!Array.isArray(images)) throw new Error('Expected images')
  if (images.length > CHAT_IMAGE_CAP)
    throw new Error(`A message can carry at most ${CHAT_IMAGE_CAP} images.`)
  if (text.trim() === '' && images.length === 0) throw new Error('Expected a message')
  const checked = images.map(image)
  if (checked.reduce((total, each) => total + each.data.length, 0) > CHAT_PROMPT_IMAGES_MAX_BASE64)
    throw new Error(CHAT_PROMPT_IMAGES_TOO_LARGE)
  return { text, images: checked }
}
