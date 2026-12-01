declare module '*/modules/mail/src/inbound/bytes.mjs' {
  export function readStream(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array>
}

declare module '*/modules/mail/src/inbound/mime.mjs' {
  export function parseMime(bytes: Uint8Array, limits: {
    maxBodyBytes: number
    maxAttachments: number
    maxAttachmentBytes: number
    maxTotalAttachmentBytes: number
  }, envelope?: { from?: string; to?: string }): {
    messageId: string | null
    from: string
    subject: string
    inReplyTo: string | null
    references: string[]
    text: string | null
    attachments: { filename: string; content: Uint8Array }[]
  }
}
