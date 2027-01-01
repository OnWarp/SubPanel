type SessionClient = {
  device: string | null
  browser: string | null
  os: string | null
  ip: string | null
  country: string | null
  city: string | null
}

export const emptySessionClient: SessionClient = {
  device: null, browser: null, os: null, ip: null, country: null, city: null,
}

// Device and browser precedence follows OnPush's lib/user-agent.ts.
export function readSessionClient(request: Request, ip?: string): SessionClient {
  const ua = (request.headers.get('User-Agent') ?? '').slice(0, 512)
  const browsers = [
    ['Edge', /Edg(?:A|iOS)?\/(\d+)/i],
    ['Opera', /(?:OPR|OPiOS)\/(\d+)/i],
    ['Samsung Internet', /SamsungBrowser\/(\d+)/i],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/i],
    ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/i],
    ['Safari', /Version\/(\d+).*Safari\//i],
  ] as const
  let browser = null
  for (const [name, pattern] of browsers) {
    const version = pattern.exec(ua)?.[1]
    if (!version) continue
    browser = name + ' ' + version
    break
  }

  let os = null
  if (/Windows Phone/i.test(ua)) os = 'Windows Phone'
  else if (/Windows/i.test(ua)) os = 'Windows'
  else if (/iPad/i.test(ua)) os = 'iPadOS'
  else if (/iPhone|iPod/i.test(ua)) os = 'iOS'
  else if (/Android/i.test(ua)) os = 'Android'
  else if (/CrOS/i.test(ua)) os = 'ChromeOS'
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS'
  else if (/Linux/i.test(ua)) os = 'Linux'

  let device = null
  if (/iPad|Tablet|Silk/i.test(ua) || (os === 'Android' && !/Mobile/i.test(ua))) device = '平板'
  else if (/iPhone|iPod|Mobile|Windows Phone/i.test(ua)) device = '手机'
  else if (os) device = '桌面设备'

  const city = request.cf?.city
  const country = request.cf?.country
  return {
    device, browser, os, ip: ip ?? null,
    country: typeof country === 'string' && /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : null,
    city: typeof city === 'string' ? city.trim().slice(0, 128) || null : null,
  }
}

export type { SessionClient }
