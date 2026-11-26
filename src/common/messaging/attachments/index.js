/** Read only media supplied by the authenticated message, never URLs in prose. */
export function messageAttachments(message = {}) {
  const content = message.content || {};
  const candidates = [
    ...(['image', 'file'].includes(content.type) || content.mediaUrl || content.media_url ? [content] : []),
    ...(Array.isArray(content.attachments) ? content.attachments : []),
    ...(Array.isArray(message.attachments) ? message.attachments : [])
  ];
  const unique = new Map();
  for (const file of candidates) {
    const url = file.mediaUrl || file.media_url || file.content_url || file.url;
    if (typeof url !== 'string' || !url || unique.has(url)) continue;
    unique.set(url, {
      url, name: String(file.name || file.fileName || file.altText || 'Customer upload').slice(0, 200),
      mediaType: String(file.mediaType || file.content_type || file.type || '').slice(0, 100)
    });
  }
  return [...unique.values()];
}

export function hasMessageAttachment(message) {
  return messageAttachments(message).length > 0;
}
