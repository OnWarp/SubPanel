import { decode as decodeJpeg } from 'jpeg-js'
import { apiError } from '../platform/api-error.js'

export type BrandImageKind = 'logo' | 'logoDark' | 'favicon'

export const LOGO_MAX_BYTES = 2 * 1024 * 1024
export const FAVICON_MAX_BYTES = 512 * 1024
const MAX_EDGE = 4096
const MAX_PIXELS = 4_000_000

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)

type Decoded = { width: number; height: number; rgba: Uint8Array }
type Sanitized = { bytes: Uint8Array; mime: 'image/png' | 'image/webp' }

function invalid(message: string) {
  return apiError(400, 'VALIDATION_FAILED', message, { field: 'file' })
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[offset + index] ?? 0)
  return text
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

const CRC_TABLE = new Uint32Array(256)
for (let value = 0; value < 256; value += 1) {
  let crc = value
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1)
  CRC_TABLE[value] = crc >>> 0
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function assertDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw invalid('图片尺寸无效')
  }
  if (width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) throw invalid('图片像素过多')
}

async function inflate(data: Uint8Array, maxOut: number): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate')
  const reader = stream.readable.getReader()
  const writer = stream.writable.getWriter()
  const chunks: Uint8Array[] = []
  let total = 0
  const pumping = writer.write(data).then(() => writer.close()).catch((error: unknown) => error)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxOut) {
        await reader.cancel().catch(() => undefined)
        throw invalid('图片解码后过大')
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    if (error instanceof Error && error.name === 'ApiError') throw error
    throw invalid('图片无法解码')
  }
  const writeError = await pumping
  if (writeError) throw invalid('图片无法解码')
  return concat(chunks)
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate')
  const output = new Response(stream.readable).arrayBuffer()
  const writer = stream.writable.getWriter()
  await writer.write(data)
  await writer.close()
  return new Uint8Array(await output)
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const leftDistance = Math.abs(estimate - left)
  const upDistance = Math.abs(estimate - up)
  const diagonal = Math.abs(estimate - upLeft)
  if (leftDistance <= upDistance && leftDistance <= diagonal) return left
  return upDistance <= diagonal ? up : upLeft
}

function unfilter(inflated: Uint8Array, height: number, rowBytes: number, bytesPerPixel: number): Uint8Array {
  if (inflated.length !== height * (rowBytes + 1)) throw invalid('PNG 数据长度无效')
  const out = new Uint8Array(height * rowBytes)
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (rowBytes + 1)]
    const source = y * (rowBytes + 1) + 1
    const target = y * rowBytes
    if (filter > 4) throw invalid('PNG 过滤器无效')
    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= bytesPerPixel ? out[target + x - bytesPerPixel] : 0
      const up = y > 0 ? out[target - rowBytes + x] : 0
      const upLeft = y > 0 && x >= bytesPerPixel ? out[target - rowBytes + x - bytesPerPixel] : 0
      const raw = inflated[source + x]
      const value = filter === 1 ? raw + left
        : filter === 2 ? raw + up
          : filter === 3 ? raw + Math.floor((left + up) / 2)
            : filter === 4 ? raw + paeth(left, up, upLeft)
              : raw
      out[target + x] = value & 0xff
    }
  }
  return out
}

function sample(row: Uint8Array, index: number, bitDepth: number): number {
  if (bitDepth === 8) return row[index]
  if (bitDepth === 16) return row[index * 2]
  const start = index * bitDepth
  const shift = 8 - bitDepth - (start & 7)
  return (row[start >> 3] >> shift) & ((1 << bitDepth) - 1)
}

function scaleSample(value: number, bitDepth: number): number {
  if (bitDepth === 8 || bitDepth === 16) return value
  const max = (1 << bitDepth) - 1
  return Math.round((value / max) * 255)
}

function decodePng(bytes: Uint8Array): Decoded {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) throw invalid('PNG 文件头无效')
  const view = viewOf(bytes)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  const idat: Uint8Array[] = []
  let palette: Uint8Array | null = null
  let transparency: Uint8Array | null = null
  let sawHeader = false
  let sawEnd = false
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = ascii(bytes, offset + 4, 4)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const crcOffset = dataEnd
    if (length < 0 || crcOffset + 4 > bytes.length) throw invalid('PNG 块无效')
    const expected = view.getUint32(crcOffset)
    if (crc32(bytes.subarray(offset + 4, dataEnd)) !== expected) throw invalid('PNG 校验失败')
    const data = bytes.subarray(dataStart, dataEnd)
    if (!sawHeader) {
      if (type !== 'IHDR' || data.length !== 13) throw invalid('PNG 文件头无效')
      width = view.getUint32(dataStart)
      height = view.getUint32(dataStart + 4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw invalid('不支持这种 PNG')
      assertDimensions(width, height)
      sawHeader = true
    } else if (type === 'PLTE') {
      palette = data
    } else if (type === 'tRNS') {
      transparency = data
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      sawEnd = true
      break
    }
    offset = crcOffset + 4
  }
  if (!sawHeader || !sawEnd || idat.length === 0) throw invalid('PNG 内容不完整')
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels) throw invalid('不支持这种 PNG')
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw invalid('不支持这种 PNG')
  if (colorType === 3 && (bitDepth === 16 || !palette || palette.length % 3 !== 0)) throw invalid('PNG 调色板无效')
  if ((colorType === 2 || colorType === 4 || colorType === 6) && bitDepth < 8) throw invalid('不支持这种 PNG')
  const rowBytes = Math.ceil((width * bitDepth * channels) / 8)
  const bytesPerPixel = Math.max(1, Math.ceil((bitDepth * channels) / 8))
  const raw = unfilter(awaitInflate(concat(idat), height * (rowBytes + 1)), height, rowBytes, bytesPerPixel)
  return { width, height, rgba: expandPng(raw, width, height, bitDepth, colorType, rowBytes, palette, transparency) }
}

function awaitInflate(data: Uint8Array, maxOut: number): Uint8Array {
  throw new Error(`inflate must be awaited:${data.byteLength}:${maxOut}`)
}

function expandPng(
  raw: Uint8Array,
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  rowBytes: number,
  palette: Uint8Array | null,
  transparency: Uint8Array | null,
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  const grayKey = transparency && colorType === 0 && transparency.length >= 2 ? (transparency[0] << 8) | transparency[1] : null
  const rgbKey = transparency && colorType === 2 && transparency.length >= 6
    ? [(transparency[0] << 8) | transparency[1], (transparency[2] << 8) | transparency[3], (transparency[4] << 8) | transparency[5]]
    : null
  for (let y = 0; y < height; y += 1) {
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes)
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4
      if (colorType === 3 && palette) {
        const index = sample(row, x, bitDepth)
        const source = index * 3
        rgba[target] = palette[source] ?? 0
        rgba[target + 1] = palette[source + 1] ?? 0
        rgba[target + 2] = palette[source + 2] ?? 0
        rgba[target + 3] = transparency && index < transparency.length ? transparency[index] : 255
        continue
      }
      const channels = colorType === 0 ? 1 : colorType === 4 ? 2 : colorType === 2 ? 3 : 4
      const values = Array.from({ length: channels }, (_, channel) => scaleSample(sample(row, x * channels + channel, bitDepth), bitDepth))
      if (colorType === 0 || colorType === 4) {
        rgba[target] = values[0]
        rgba[target + 1] = values[0]
        rgba[target + 2] = values[0]
        rgba[target + 3] = colorType === 4 ? values[1] : (grayKey !== null && sample(row, x, bitDepth) === grayKey ? 0 : 255)
      } else {
        rgba[target] = values[0]
        rgba[target + 1] = values[1]
        rgba[target + 2] = values[2]
        const keyed = rgbKey !== null && values[0] === (rgbKey[0] & 0xff) && values[1] === (rgbKey[1] & 0xff) && values[2] === (rgbKey[2] & 0xff)
        rgba[target + 3] = colorType === 6 ? values[3] : (keyed ? 0 : 255)
      }
    }
  }
  return rgba
}

async function decodePngBytes(bytes: Uint8Array): Promise<Decoded> {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) throw invalid('PNG 文件头无效')
  const view = viewOf(bytes)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  const idat: Uint8Array[] = []
  let palette: Uint8Array | null = null
  let transparency: Uint8Array | null = null
  let sawHeader = false
  let sawEnd = false
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = ascii(bytes, offset + 4, 4)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) throw invalid('PNG 块无效')
    if (crc32(bytes.subarray(offset + 4, dataEnd)) !== view.getUint32(dataEnd)) throw invalid('PNG 校验失败')
    const data = bytes.subarray(dataStart, dataEnd)
    if (!sawHeader) {
      if (type !== 'IHDR' || data.length !== 13) throw invalid('PNG 文件头无效')
      width = view.getUint32(dataStart)
      height = view.getUint32(dataStart + 4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw invalid('不支持这种 PNG')
      assertDimensions(width, height)
      sawHeader = true
    } else if (type === 'PLTE') palette = data
    else if (type === 'tRNS') transparency = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') {
      sawEnd = true
      break
    }
    offset = dataEnd + 4
  }
  if (!sawHeader || !sawEnd || idat.length === 0) throw invalid('PNG 内容不完整')
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels || ![1, 2, 4, 8, 16].includes(bitDepth)) throw invalid('不支持这种 PNG')
  if ((colorType === 2 || colorType === 4 || colorType === 6) && bitDepth < 8) throw invalid('不支持这种 PNG')
  if (colorType === 3 && (bitDepth === 16 || !palette || palette.length % 3 !== 0)) throw invalid('PNG 调色板无效')
  const rowBytes = Math.ceil((width * bitDepth * channels) / 8)
  const bytesPerPixel = Math.max(1, Math.ceil((bitDepth * channels) / 8))
  const raw = unfilter(await inflate(concat(idat), height * (rowBytes + 1)), height, rowBytes, bytesPerPixel)
  return { width, height, rgba: expandPng(raw, width, height, bitDepth, colorType, rowBytes, palette, transparency) }
}

export async function encodePng(image: Decoded): Promise<Uint8Array> {
  assertDimensions(image.width, image.height)
  if (image.rgba.length < image.width * image.height * 4) throw invalid('图片无法编码')
  const header = new Uint8Array(13)
  const headerView = new DataView(header.buffer)
  headerView.setUint32(0, image.width)
  headerView.setUint32(4, image.height)
  header[8] = 8
  header[9] = 6
  const rows = new Uint8Array(image.height * (image.width * 4 + 1))
  for (let y = 0; y < image.height; y += 1) {
    const target = y * (image.width * 4 + 1)
    rows[target] = 0
    rows.set(image.rgba.subarray(y * image.width * 4, (y + 1) * image.width * 4), target + 1)
  }
  const compressed = await deflate(rows)
  return concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array()),
  ])
}

function decodeJpegImage(bytes: Uint8Array): Decoded {
  let image: { width: number; height: number; data: Uint8Array }
  try {
    image = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: false,
      maxResolutionInMP: MAX_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 32,
    })
  } catch {
    throw invalid('JPEG 无法解码')
  }
  assertDimensions(image.width, image.height)
  if (image.data.length < image.width * image.height * 4) throw invalid('JPEG 无法解码')
  return { width: image.width, height: image.height, rgba: image.data.subarray(0, image.width * image.height * 4) }
}

type RiffChunk = { type: string; data: Uint8Array }

function parseWebp(bytes: Uint8Array): RiffChunk[] {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') throw invalid('WebP 文件头无效')
  const declared = viewOf(bytes).getUint32(4, true)
  if (declared < 4 || declared + 8 > bytes.length) throw invalid('WebP 长度无效')
  const end = declared + 8
  const chunks: RiffChunk[] = []
  let offset = 12
  while (offset + 8 <= end) {
    const type = ascii(bytes, offset, 4)
    const size = viewOf(bytes).getUint32(offset + 4, true)
    const dataEnd = offset + 8 + size
    if (dataEnd > end) throw invalid('WebP 块无效')
    chunks.push({ type, data: bytes.subarray(offset + 8, dataEnd) })
    offset = dataEnd + (size & 1)
  }
  if (!chunks.length) throw invalid('WebP 内容不完整')
  return chunks
}

function vp8Size(data: Uint8Array): { width: number; height: number } {
  if (data.length < 10 || (data[0] & 1) !== 0 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) {
    throw invalid('WebP 图像无效')
  }
  return {
    width: data[6] | ((data[7] & 0x3f) << 8),
    height: data[8] | ((data[9] & 0x3f) << 8),
  }
}

function vp8lSize(data: Uint8Array): { width: number; height: number } {
  if (data.length < 5 || data[0] !== 0x2f) throw invalid('WebP 图像无效')
  const bits = data[1] | (data[2] << 8) | (data[3] << 16) | (data[4] << 24)
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
}

function buildWebp(chunks: RiffChunk[]): Uint8Array {
  const body = concat(chunks.map((chunk) => {
    const header = new Uint8Array(8)
    header.set(new TextEncoder().encode(chunk.type))
    new DataView(header.buffer).setUint32(4, chunk.data.length, true)
    return concat([header, chunk.data, chunk.data.length & 1 ? Uint8Array.of(0) : new Uint8Array()])
  }))
  const out = new Uint8Array(12 + body.length)
  out.set(new TextEncoder().encode('RIFF'))
  new DataView(out.buffer).setUint32(4, body.length + 4, true)
  out.set(new TextEncoder().encode('WEBP'), 8)
  out.set(body, 12)
  return out
}

function remuxWebp(bytes: Uint8Array): Uint8Array {
  const chunks = parseWebp(bytes)
  if (chunks.some((chunk) => chunk.type === 'ANIM' || chunk.type === 'ANMF')) throw invalid('不支持动画 WebP')
  const image = chunks.filter((chunk) => chunk.type === 'VP8 ' || chunk.type === 'VP8L')
  if (image.length !== 1) throw invalid('WebP 图像无效')
  const size = image[0].type === 'VP8 ' ? vp8Size(image[0].data) : vp8lSize(image[0].data)
  assertDimensions(size.width, size.height)
  const extended = chunks.find((chunk) => chunk.type === 'VP8X')
  if (extended) {
    if (extended.data.length < 10) throw invalid('WebP 图像无效')
    if ((extended.data[0] & 0x02) !== 0) throw invalid('不支持动画 WebP')
    const canvasWidth = 1 + (extended.data[4] | (extended.data[5] << 8) | (extended.data[6] << 16))
    const canvasHeight = 1 + (extended.data[7] | (extended.data[8] << 8) | (extended.data[9] << 16))
    assertDimensions(canvasWidth, canvasHeight)
  }
  const kept = chunks.filter((chunk) => chunk.type === 'VP8X' || chunk.type === 'ALPH' || chunk.type === 'VP8 ' || chunk.type === 'VP8L')
  return buildWebp(kept)
}

function decodeBmp(bytes: Uint8Array): Decoded {
  if (bytes.length < 40) throw invalid('ICO 图像无效')
  const view = viewOf(bytes)
  const headerSize = view.getUint32(0, true)
  if (headerSize < 40 || bytes.length < headerSize) throw invalid('ICO 图像无效')
  const width = view.getInt32(4, true)
  const rawHeight = view.getInt32(8, true)
  const bitCount = view.getUint16(14, true)
  const compression = view.getUint32(16, true)
  if (width < 1 || compression !== 0 || (bitCount !== 24 && bitCount !== 32)) throw invalid('不支持这种 ICO')
  const topDown = rawHeight < 0
  const absHeight = Math.abs(rawHeight)
  const height = !topDown && absHeight % 2 === 0 ? absHeight / 2 : absHeight
  assertDimensions(width, height)
  const stride = Math.floor(((width * (bitCount / 8)) + 3) / 4) * 4
  const pixels = headerSize
  if (pixels + stride * height > bytes.length) throw invalid('ICO 图像无效')
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sourceRow = topDown ? y : height - 1 - y
    const source = pixels + sourceRow * stride
    for (let x = 0; x < width; x += 1) {
      const at = source + x * (bitCount / 8)
      const target = (y * width + x) * 4
      rgba[target] = bytes[at + 2]
      rgba[target + 1] = bytes[at + 1]
      rgba[target + 2] = bytes[at]
      rgba[target + 3] = bitCount === 32 ? bytes[at + 3] : 255
    }
  }
  if (bitCount === 32 && rgba.every((_, index) => index % 4 !== 3 || rgba[index] === 0)) {
    for (let index = 3; index < rgba.length; index += 4) rgba[index] = 255
  }
  return { width, height, rgba }
}

async function decodeIco(bytes: Uint8Array): Promise<Decoded> {
  if (bytes.length < 6) throw invalid('ICO 文件头无效')
  const view = viewOf(bytes)
  if (view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== 1) throw invalid('ICO 文件头无效')
  const count = view.getUint16(4, true)
  if (count < 1 || bytes.length < 6 + count * 16) throw invalid('ICO 内容不完整')
  let best: Decoded | null = null
  let bestArea = 0
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16
    const stored = view.getUint32(entry + 8, true)
    const offset = view.getUint32(entry + 12, true)
    if (stored < 1 || offset + stored > bytes.length) throw invalid('ICO 图像无效')
    const image = bytes.subarray(offset, offset + stored)
    let decoded: Decoded
    if (PNG_SIGNATURE.every((value, signature) => image[signature] === value)) decoded = await decodePngBytes(image)
    else decoded = decodeBmp(image)
    const area = decoded.width * decoded.height
    if (area > bestArea) {
      best = decoded
      bestArea = area
    }
  }
  if (!best) throw invalid('ICO 内容不完整')
  return best
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = ascii(bytes.subarray(0, Math.min(bytes.length, 256)), 0, Math.min(bytes.length, 256)).trim().toLowerCase()
  return head.startsWith('<svg') || head.startsWith('<?xml') || head.includes('<svg')
}

function kindLimit(kind: BrandImageKind): number {
  return kind === 'favicon' ? FAVICON_MAX_BYTES : LOGO_MAX_BYTES
}

export async function sanitizeBrandImage(kind: BrandImageKind, bytes: Uint8Array): Promise<Sanitized> {
  if (bytes.byteLength < 1) throw invalid('请选择图片文件')
  if (bytes.byteLength > kindLimit(kind)) throw invalid(kind === 'favicon' ? 'Favicon 不能超过 512 KiB' : 'Logo 不能超过 2 MiB')
  if (looksLikeSvg(bytes)) throw invalid('不支持 SVG')
  const png = PNG_SIGNATURE.every((value, index) => bytes[index] === value)
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const webp = bytes.length > 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP'
  const ico = bytes.length > 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0
  if (kind === 'favicon') {
    if (!png && !ico) throw invalid('Favicon 只支持 ICO 或 PNG')
  } else if (!png && !jpeg && !webp) {
    throw invalid('Logo 只支持 PNG、JPEG 或 WebP')
  }
  if (webp && kind !== 'favicon') return { bytes: remuxWebp(bytes), mime: 'image/webp' }
  const decoded = png ? await decodePngBytes(bytes) : jpeg ? decodeJpegImage(bytes) : await decodeIco(bytes)
  return { bytes: await encodePng(decoded), mime: 'image/png' }
}

void decodePng
