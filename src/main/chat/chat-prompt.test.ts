import { describe, expect, it } from 'vitest'
import { chatPrompt } from './chat-prompt'

const base64 = (bytes: string): string => Buffer.from(bytes, 'latin1').toString('base64')

const PNG = base64('\x89PNG\r\n\x1a\n\0\0\0\rIHDR')
const JPEG = base64('\xff\xd8\xff\xe0\0\x10JFIF')
const GIF = base64('GIF89a\x01\0\x01\0')
const WEBP = base64('RIFF\x24\0\0\0WEBPVP8 ')

describe('chatPrompt', () => {
  it('accepts PNG, JPEG, GIF and WebP images whose bytes match their type', () => {
    const images = [
      { mediaType: 'image/png', data: PNG },
      { mediaType: 'image/jpeg', data: JPEG },
      { mediaType: 'image/gif', data: GIF },
      { mediaType: 'image/webp', data: WEBP }
    ]
    expect(chatPrompt({ text: 'What is this?', images })).toEqual({ text: 'What is this?', images })
  })

  it('accepts images without text', () => {
    expect(
      chatPrompt({ text: '', images: [{ mediaType: 'image/png', data: PNG }] }).images
    ).toEqual([{ mediaType: 'image/png', data: PNG }])
  })

  it('reads the type from the bytes, not the type the file was named as', () => {
    expect(
      chatPrompt({ text: '', images: [{ mediaType: 'image/png', data: WEBP }] }).images
    ).toEqual([{ mediaType: 'image/webp', data: WEBP }])
  })

  it('refuses bytes that are none of the types Claude reads', () => {
    expect(() =>
      chatPrompt({ text: 'x', images: [{ mediaType: 'image/png', data: base64('<svg/>') }] })
    ).toThrow('Only PNG, JPEG, GIF and WebP images can be sent.')
  })

  it('refuses data that is not base64', () => {
    expect(() =>
      chatPrompt({ text: 'x', images: [{ mediaType: 'image/png', data: 'not base64!' }] })
    ).toThrow('Expected an image')
  })

  it('refuses an image whose base64 is over 5 MB', () => {
    const big = Buffer.alloc((5 * 1024 * 1024 * 3) / 4 + 3)
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(big)
    expect(() =>
      chatPrompt({ text: 'x', images: [{ mediaType: 'image/png', data: big.toString('base64') }] })
    ).toThrow('Images must be 3.75 MB or smaller.')
  })

  it('refuses images that each fit but together would overflow the agent message limit', () => {
    const png = Buffer.alloc(3.5 * 1024 * 1024)
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(png)
    const image = { mediaType: 'image/png', data: png.toString('base64') }
    expect(
      chatPrompt({ text: 'x', images: Array.from({ length: 4 }, () => image) }).images
    ).toHaveLength(4)
    expect(() => chatPrompt({ text: 'x', images: Array.from({ length: 7 }, () => image) })).toThrow(
      "One message's images must add up to 15 MB or less."
    )
  })

  it('refuses more than ten images', () => {
    const images = Array.from({ length: 11 }, () => ({ mediaType: 'image/png', data: PNG }))
    expect(() => chatPrompt({ text: 'x', images })).toThrow(
      'A message can carry at most 10 images.'
    )
  })

  it('refuses a prompt with neither text nor images', () => {
    expect(() => chatPrompt({ text: '  ', images: [] })).toThrow('Expected a message')
  })
})
