export const CHAT_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/plain',
]);

export function validChatFileContent(data: Uint8Array, mime: string): boolean {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => data[index] === byte);
  if (mime === 'image/jpeg') return starts(0xff, 0xd8, 0xff);
  if (mime === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (mime === 'image/webp') return starts(0x52, 0x49, 0x46, 0x46) &&
    String.fromCharCode(...data.slice(8, 12)) === 'WEBP';
  if (mime === 'application/pdf') return starts(0x25, 0x50, 0x44, 0x46, 0x2d);
  if (mime.includes('openxmlformats')) {
    if (!starts(0x50, 0x4b, 0x03, 0x04)) return false;
    const archive = Buffer.from(data);
    return archive.includes(Buffer.from('[Content_Types].xml')) &&
      archive.includes(Buffer.from(mime.includes('wordprocessingml') ? 'word/' : 'xl/'));
  }
  if (mime === 'text/plain') {
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(data);
      return !content.includes('\0') && !/^\s*<(?:!doctype|html|script|svg)/i.test(content);
    } catch { return false; }
  }
  return false;
}
