import { expect, it } from 'vitest'

const PNG = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
), (char) => char.charCodeAt(0))

it('reports image APIs available to the worker', async () => {
  const flags = {
    createImageBitmap: typeof createImageBitmap,
    OffscreenCanvas: typeof OffscreenCanvas,
    ImageDecoder: typeof ImageDecoder,
    DecompressionStream: typeof DecompressionStream,
    CompressionStream: typeof CompressionStream,
  }
  console.log(JSON.stringify(flags))
  let decoded = 'no'
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(new Blob([PNG], { type: 'image/png' }))
      decoded = `${bitmap.width}x${bitmap.height}`
      if (typeof OffscreenCanvas === 'function') {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext('2d')
        context?.drawImage(bitmap, 0, 0)
        const blob = await canvas.convertToBlob({ type: 'image/png' })
        decoded += ` blob=${blob.size}`
      }
    } catch (error) {
      decoded = error instanceof Error ? error.message : String(error)
    }
  }
  console.log(decoded)
  expect(flags.DecompressionStream).toBe('function')
})
