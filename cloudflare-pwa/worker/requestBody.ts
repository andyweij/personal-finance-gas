/** Reads a request body as UTF-8 text, or returns null as soon as it exceeds maxBytes. */
export async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    buf.set(ch, offset);
    offset += ch.byteLength;
  }
  return new TextDecoder().decode(buf);
}
