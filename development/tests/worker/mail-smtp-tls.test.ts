import { describe, expect, it, vi } from 'vitest'
import { sendViaSmtp, type SmtpConfig, type SmtpMessage } from '../../../worker/accounts/mail-smtp.js'

// F11 regression: production SMTP must reach verified TLS before the envelope
// (MAIL FROM / RCPT TO / DATA) is sent, with an explicit TLS mode and one
// unified session deadline. The relay socket is faked through the injectable
// connect function.

type FakeSocket = {
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
  closed: Promise<unknown>
  close: () => Promise<void>
  startTls?: (options: { expectedServerHostname?: string }) => FakeSocket
}

function fakeRelay(options: { starttls: boolean }): {
  socket: FakeSocket
  written: () => string
  tlsUpgrades: Array<{ expectedServerHostname?: string }>
} {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const written: string[] = []
  const tlsUpgrades: Array<{ expectedServerHostname?: string }> = []
  let buffer = ''
  let authStage = 0
  let tlsActive = false

  const makeSocket = (greet: boolean): FakeSocket => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const readable = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
    const reply = (text: string) => controller.enqueue(encoder.encode(text))
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        const text = decoder.decode(chunk)
        written.push(text)
        buffer += text
        let index: number
        while ((index = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          if (line.startsWith('EHLO')) {
            reply(tlsActive || !options.starttls ? '250 relay ok\r\n' : '250-relay\r\n250 STARTTLS\r\n')
          } else if (line === 'STARTTLS') {
            reply('220 go ahead\r\n')
          } else if (line === 'AUTH LOGIN') {
            authStage = 1
            reply('334 username\r\n')
          } else if (authStage === 1) {
            authStage = 2
            reply('334 password\r\n')
          } else if (authStage === 2) {
            authStage = 0
            reply('235 ok\r\n')
          } else if (line.startsWith('MAIL FROM')) {
            reply('250 ok\r\n')
          } else if (line.startsWith('RCPT TO')) {
            reply('250 ok\r\n')
          } else if (line === 'DATA') {
            reply('354 end with dot\r\n')
          } else if (line === '.') {
            reply('250 queued\r\n')
          } else if (line === 'QUIT') {
            reply('221 bye\r\n')
          }
        }
      },
    })
    const socket: FakeSocket = {
      readable,
      writable,
      closed: Promise.resolve(),
      close: async () => { try { controller.close() } catch { /* already closed */ } },
      startTls: (tlsOptions) => {
        tlsUpgrades.push(tlsOptions)
        tlsActive = true
        return makeSocket(false)
      },
    }
    // Greeting (only on the initial plaintext socket; after STARTTLS the server
    // does not send another greeting).
    if (greet) reply('220 relay ready\r\n')
    return socket
  }
  const socket = makeSocket(true)
  return { socket, written: () => written.join(''), tlsUpgrades }
}

const message: SmtpMessage = {
  from: 'panel@example.com', to: 'user@example.com', subject: 'code', text: '123456', html: '<p>123456</p>',
}

const baseConfig: SmtpConfig = { host: 'mail.example.com', port: 587, secure: false }

describe('F11 SMTP transport security', () => {
  it('requires verified TLS in production when the relay does not offer STARTTLS', async () => {
    const relay = fakeRelay({ starttls: false })
    const connect = vi.fn(() => relay.socket)
    await expect(sendViaSmtp({ ...baseConfig, requireTls: true }, message, connect as never))
      .rejects.toThrow(/STARTTLS/)
    const sent = relay.written()
    expect(sent).toContain('EHLO')
    // The envelope and body never leave without verified TLS.
    expect(sent).not.toContain('MAIL FROM')
    expect(sent).not.toContain('RCPT TO')
    expect(sent).not.toContain('DATA')
    expect(relay.tlsUpgrades).toHaveLength(0)
  })

  it('upgrades via STARTTLS with hostname-validated TLS and then sends the envelope', async () => {
    const relay = fakeRelay({ starttls: true })
    const connect = vi.fn((_address: unknown, opts: { secureTransport: string }) => {
      expect(opts.secureTransport).toBe('starttls')
      return relay.socket
    })
    await sendViaSmtp({ ...baseConfig, requireTls: true }, message, connect as never)
    expect(relay.tlsUpgrades).toEqual([{ expectedServerHostname: 'mail.example.com' }])
    const sent = relay.written()
    expect(sent).toContain('STARTTLS')
    expect(sent).toContain('MAIL FROM:<panel@example.com>')
    expect(sent).toContain('RCPT TO:<user@example.com>')
    expect(sent).toContain('DATA')
  })

  it('sends implicit TLS (port 465 style) sessions without STARTTLS', async () => {
    const relay = fakeRelay({ starttls: false })
    const connect = vi.fn((_address: unknown, opts: { secureTransport: string }) => {
      expect(opts.secureTransport).toBe('on')
      return relay.socket
    })
    await sendViaSmtp({ ...baseConfig, port: 465, secure: true, requireTls: true }, message, connect as never)
    expect(relay.tlsUpgrades).toHaveLength(0)
    expect(relay.written()).toContain('MAIL FROM:<panel@example.com>')
  })

  it('keeps the legacy cleartext behavior only when not required and no credentials are set', async () => {
    const relay = fakeRelay({ starttls: false })
    await sendViaSmtp({ ...baseConfig }, message, (() => relay.socket) as never)
    expect(relay.written()).toContain('MAIL FROM:<panel@example.com>')
  })

  it('still refuses cleartext credentialed sessions without the flag (legacy guard)', async () => {
    const relay = fakeRelay({ starttls: false })
    await expect(sendViaSmtp({ ...baseConfig, user: 'u', pass: 'p' }, message, (() => relay.socket) as never))
      .rejects.toThrow(/STARTTLS/)
    expect(relay.written()).not.toContain('MAIL FROM')
  })

  it('upgrades when STARTTLS is offered even without requireTls', async () => {
    const relay = fakeRelay({ starttls: true })
    await sendViaSmtp({ ...baseConfig, user: 'u', pass: 'p' }, message, (() => relay.socket) as never)
    expect(relay.tlsUpgrades).toEqual([{ expectedServerHostname: 'mail.example.com' }])
    expect(relay.written()).toContain('AUTH LOGIN')
    expect(relay.written()).toContain('MAIL FROM:<panel@example.com>')
  })
})
