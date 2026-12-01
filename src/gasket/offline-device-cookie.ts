const name = (url: URL) => `gasket-offline-device_${url.port || (url.protocol === 'https:' ? '443' : '80')}`

export function deviceProof(request: Request) {
  const prefix = `${name(new URL(request.url))}=`
  return request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length) ?? ''
}

export function deviceCookie(url: URL, proof = '') {
  return `${name(url)}=${proof}; Path=/; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}${proof ? '' : '; Max-Age=0'}`
}
