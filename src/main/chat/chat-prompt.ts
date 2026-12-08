import {
  CHAT_IMAGE_CAP,
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_TYPES,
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

/** What each type's file starts with, so a declared type is checked against the bytes. */
const SIGNATURES: Record<ChatImageType, (bytes: Buffer) => boolean> = {
  'image/png': (bytes) => startsWith(bytes, '\x89PNG\r\n\x1a\n'),
  'image/jpeg': (bytes) => startsWith(bytes, '\xff\xd8\xff'),
  'image/gif': (bytes) => startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a'),
  'image/webp': (bytes) => startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)
}

function image(value: unknown): ChatImage {
  if (!isPlainObject(value)) throw new Error('Expected an image')
  const mediaType = CHAT_IMAGE_TYPES.find((type) => type === value.mediaType)
  if (!mediaType) throw new Error('Only PNG, JPEG, GIF and WebP images can be sent.')
  const { data } = value
  if (typeof data !== 'string' || data.length % 4 !== 0 || !BASE64.test(data))
    throw new Error('Expected an image')
  // Checked before decoding, so an oversized image is never copied.
  if ((data.length / 4) * 3 > CHAT_IMAGE_MAX_BYTES + 2)
    throw new Error('An image is larger than 5 MB.')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > CHAT_IMAGE_MAX_BYTES) throw new Error('An image is larger than 5 MB.')
  if (!SIGNATURES[mediaType](bytes)) throw new Error(`An image isn't the ${mediaType} it claims.`)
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
  return { text, images: images.map(image) }
}
