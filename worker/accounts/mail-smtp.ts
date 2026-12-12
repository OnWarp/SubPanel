import { connect } from 'cloudflare:sockets'

// Minimal SMTP submission client for Workers, built on cloudflare:sockets.
// Plain TCP is used to reach the relay; port 465 uses implicit TLS and any
// other port upgrades with STARTTLS when the server offers it. When
// config.requireTls is set (production), a relay without verified TLS fails
// closed before any envelope command; without the flag the legacy behavior
// (cleartext only when no credentials are configured) is unchanged. The
// whole session runs under one unified deadline. Only AUTH LOGIN is
// supported, which covers mainstream submission services; AUTH PLAIN /
// CRAM-MD5 relays are out of scope.
export interface SmtpConfig {
  host: string
  port: number
  user?: string
  pass?: string
  // true: TLS from the first byte (port 465); false: STARTTLS upgrade.
  secure: boolean
  // F11: explicit transport policy. When true (production), the session
  // must reach verified TLS (implicit or a successful STARTTLS upgrade) before
  // any envelope command (MAIL FROM / RCPT TO / DATA) is sent; without TLS the
  // send fails closed instead of leaking codes in cleartext.
  requireTls?: boolean
}

export interface SmtpMessage {
  from: string
  to: string
  subject: string
  text: string
  html: string
}

const COMMAND_TIMEOUT_MS = 15_000
// F11: one unified deadline for the whole upstream session (greeting,
// handshake, commands, body), so a slow relay cannot hold a Worker open.
const SESSION_TIMEOUT_MS = 30_000
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function withTimeout<T>(promise: Promise<T>, label: string, deadline?: number): Promise<T> {
  const budget = deadline === undefined ? COMMAND_TIMEOUT_MS : Math.min(COMMAND_TIMEOUT_MS, deadline - Date.now())
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      if (budget <= 0) reject(new Error(`SMTP ${label} timed out`))
      else setTimeout(() => reject(new Error(`SMTP ${label} timed out`)), budget)
    }),
  ])
}

class SmtpSession {
  private socket: Socket
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private writer: WritableStreamDefaultWriter<Uint8Array>
  private buffer = ''
  private deadline: number
  private tlsVerified = false
  private readonly host: string

  constructor(socket: Socket, host: string, sessionTimeoutMs = SESSION_TIMEOUT_MS) {
    this.socket = socket
    this.host = host
    this.reader = socket.readable.getReader()
    this.writer = socket.writable.getWriter()
    this.deadline = Date.now() + sessionTimeoutMs
  }

  async readReply(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = []
    for (;;) {
      const newline = this.buffer.indexOf('\r\n')
      if (newline >= 0) {
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 2)
        lines.push(line)
        const match = /^(\d{3})([ -])/.exec(line)
        if (match && match[2] === ' ') return { code: Number(match[1]), lines }
        continue
      }
      const chunk = await withTimeout(this.reader.read(), 'read', this.deadline)
      if (chunk.done) throw new Error('SMTP connection closed unexpectedly')
      this.buffer += decoder.decode(chunk.value, { stream: true })
    }
  }

  async command(line: string, expected: number[]): Promise<{ code: number; lines: string[] }> {
    await withTimeout(this.writer.write(encoder.encode(`${line}\r\n`)), 'write', this.deadline)
    const reply = await this.readReply()
    if (!expected.includes(reply.code)) {
      throw new Error(`SMTP command ${line.split(' ')[0]} failed with ${reply.code}: ${reply.lines.at(-1) ?? ''}`)
    }
    return reply
  }

  async writeRaw(data: string): Promise<void> {
    await withTimeout(this.writer.write(encoder.encode(data)), 'write', this.deadline)
  }

  // The upgrade validates the relay certificate chain and hostname; only a
  // successful upgrade marks the session as verified TLS.
  upgradeToTls(): void {
    this.reader.releaseLock()
    this.writer.releaseLock()
    this.socket = this.socket.startTls({ expectedServerHostname: this.host })
    this.reader = this.socket.readable.getReader()
    this.writer = this.socket.writable.getWriter()
    this.buffer = ''
    this.tlsVerified = true
  }

  get tlsUpgraded(): boolean {
    return this.tlsVerified
  }

  async close(): Promise<void> {
    try {
      await this.socket.close()
    } catch {
      // The socket may already be gone after a failed session.
    }
  }
}

function encodeWord(value: string): string {
  return `=?UTF-8?B?${btoa(String.fromCharCode(...encoder.encode(value)))}?=`
}

function encodeBase64Body(value: string): string {
  const bytes = encoder.encode(value.replaceAll('\n', '\r\n'))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/.{76}/g, '$&\r\n')
}

function buildMimeMessage(message: SmtpMessage): string {
  const boundary = `subpanel-${crypto.randomUUID().replaceAll('-', '')}`
  const messageId = `<${crypto.randomUUID()}@subpanel>`
  const headers = [
    `From: ${message.from}`,
    `To: ${message.to}`,
    `Subject: ${encodeWord(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ]
  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeBase64Body(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeBase64Body(message.html),
    `--${boundary}--`,
  ]
  const payload = [...headers, '', ...parts].join('\r\n')
  // Dot-stuffing for the DATA phase.
  return payload
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n')
}

export async function sendViaSmtp(
  config: SmtpConfig,
  message: SmtpMessage,
  connectFn: typeof connect = connect,
): Promise<void> {
  const socket = connectFn(
    { hostname: config.host, port: config.port },
    { secureTransport: config.secure ? 'on' : 'starttls', allowHalfOpen: false },
  )
  const session = new SmtpSession(socket, config.host)
  try {
    await session.readReply() // 220 greeting (not asserted; some relays vary)
    const ehlo = await session.command(`EHLO ${config.host}`, [250])
    if (!config.secure && ehlo.lines.some((line) => line.toUpperCase().includes('STARTTLS'))) {
      await session.command('STARTTLS', [220])
      session.upgradeToTls()
      await session.command(`EHLO ${config.host}`, [250])
    }
    // F11: envelope and body are sent only after verified TLS. In production
    // (requireTls) a relay that does not offer STARTTLS fails closed; the
    // legacy tolerance for credentialed cleartext sessions without the flag
    // is unchanged.
    if (!config.secure && !session.tlsUpgraded && (config.requireTls || config.user)) {
      throw new Error('SMTP server does not offer STARTTLS; refusing to send without verified TLS')
    }
    if (config.user) {
      const encode = (value: string) => btoa(String.fromCharCode(...encoder.encode(value)))
      await session.command('AUTH LOGIN', [334])
      await session.command(encode(config.user), [334])
      await session.command(encode(config.pass ?? ''), [235])
    }
    await session.command(`MAIL FROM:<${message.from}>`, [250])
    await session.command(`RCPT TO:<${message.to}>`, [250, 251])
    await session.command('DATA', [354])
    await session.writeRaw(`${buildMimeMessage(message)}\r\n.\r\n`)
    const accepted = await session.readReply()
    if (accepted.code !== 250) {
      throw new Error(`SMTP message rejected with ${accepted.code}: ${accepted.lines.at(-1) ?? ''}`)
    }
    await session.command('QUIT', [221])
  } finally {
    await session.close()
  }
}
