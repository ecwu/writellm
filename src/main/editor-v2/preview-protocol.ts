import { randomUUID } from 'node:crypto'
import { protocol } from 'electron'
import { APP_URL } from '../../shared/security/urls'

const scheme = 'writellm-preview'
const authority = `${scheme}://pdf/`
const previews = new Map<string, Buffer>()

export function grantV2Preview(pdf: Buffer): string {
  const url = `${authority}${randomUUID()}`
  previews.set(url, pdf)
  return url
}

export function revokeV2Preview(url: string): void {
  previews.delete(url)
}

export function registerV2PreviewHandler(): void {
  protocol.handle(scheme, serveV2Preview)
}

export function serveV2Preview(request: Request): Response {
  const origin = request.headers.get('origin')
  const developmentUrl = process.env['ELECTRON_RENDERER_URL']
  const developmentOrigin = URL.canParse(developmentUrl ?? '')
    ? new URL(developmentUrl ?? '').origin
    : undefined
  const allowed = origin === null || origin === APP_URL.slice(0, -1) || origin === developmentOrigin
  const bytes = allowed ? previews.get(request.url) : undefined
  if (bytes === undefined) return new Response(null, { status: 404 })

  const headers = new Headers({
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'content-type': 'application/pdf',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
    vary: 'Origin'
  })
  if (origin !== null) headers.set('access-control-allow-origin', origin)
  headers.set('access-control-expose-headers', 'Accept-Ranges, Content-Length, Content-Range')
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD')
    return new Response(null, { status: 405, headers })
  }

  const range = request.headers.get('range')
  if (range === null || request.method === 'HEAD') {
    headers.set('content-length', String(bytes.length))
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), { headers })
  }
  const bounds = byteRange(range, bytes.length)
  if (bounds === null) {
    headers.set('content-range', `bytes */${bytes.length}`)
    return new Response(null, { status: 416, headers })
  }
  const [start, end] = bounds
  headers.set('content-range', `bytes ${start}-${end}/${bytes.length}`)
  headers.set('content-length', String(end - start + 1))
  return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers })
}

function byteRange(range: string, length: number): [number, number] | null {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(range)
  if (match === null) return null
  const [, first, last] = match
  if (first === '' && last === '') return null
  const start = first === '' ? Math.max(0, length - Number(last)) : Number(first)
  const end = first === '' || last === '' ? length - 1 : Math.min(Number(last), length - 1)
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end
    ? [start, end]
    : null
}
