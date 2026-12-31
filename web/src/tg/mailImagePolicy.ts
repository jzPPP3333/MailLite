import { isOwnInlineAttachmentUrl } from './mailCssSanitizer.ts';

export const BLANK_PIXEL_URI =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// Resolve only local attachments and embedded images, regardless of saved preferences.
export function resolveSafeImgSrc(
  raw: string,
  messageId: number,
  cidMap: ReadonlyMap<string, number>
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (/^cid:/i.test(trimmed)) {
    const cidKey = trimmed
      .slice(4)
      .trim()
      .replace(/^[<\s]+|[>\s]+$/g, '')
      .toLowerCase();
    const attId = cidMap.get(cidKey);
    if (attId && messageId > 0) {
      return `/api/messages/${messageId}/attachments/${attId}?inline=1`;
    }
    return BLANK_PIXEL_URI;
  }

  if (isOwnInlineAttachmentUrl(trimmed, messageId)) {
    return trimmed;
  }

  if (
    /^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    return BLANK_PIXEL_URI;
  }

  return '';
}
