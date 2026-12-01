const port = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80')
const name = (url: URL) => `gasket-offline-device_${port(url)}`

export function deviceProof(request: Request) {
  const prefix = `${name(new URL(request.url))}=`
  return request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length) ?? ''
}

export function deviceCookie(url: URL, proof = '', maxAge = 0) {
  return `${name(url)}=${proof}; Path=/; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}; Max-Age=${maxAge}`
}

// The browser can compare this public ID while offline. It cannot authorize an API call.
export function deviceBindingCookie(url: URL, id = '', maxAge = 0) {
  return `gasket-offline-binding_${port(url)}=${id}; Path=/; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}; Max-Age=${maxAge}`
}

export function clearOfflineBindingOnSessionChange(request: Request, response: Response) {
  if (!response.headers.getSetCookie().some(cookie => /^(?:__Host-operator_session|operator_session_local(?:_[^=]+)?)=/.test(cookie))) return response
  const headers = new Headers(response.headers), url = new URL(request.url)
  headers.append('Set-Cookie', deviceCookie(url))
  headers.append('Set-Cookie', deviceBindingCookie(url))
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
