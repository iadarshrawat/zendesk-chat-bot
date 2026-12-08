import axios from 'axios';
import sharp from 'sharp';
import { RAG_CONFIG } from '../../../config/rag/index.js';
import { runBudgetedIO } from '../../../common/utils/responseBudget/index.js';

function attachmentError(code) {
  return Object.assign(new Error(code), { code });
}

export function isTrustedAttachmentUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const tenant = process.env.ZENDESK_SUBDOMAIN?.trim();
    const configured = String(process.env.BOT_ATTACHMENT_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    return ['media.smooch.io', 'api.smooch.io', ...(tenant ? [`${tenant}.zendesk.com`] : []), ...configured].includes(url.hostname)
      || /^p\d+\.zdusercontent\.com$/.test(url.hostname);
  } catch { return false; }
}

/** Bound downloads, revalidate redirects, and never forward Zendesk/API credentials. */
export async function downloadAttachment(file, { get = axios.get } = {}) {
  return runBudgetedIO(async ({ signal, timeoutMs }) => {
    let url = file.url;
    const deadline = Date.now() + timeoutMs;
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (!isTrustedAttachmentUrl(url)) throw attachmentError('ATTACHMENT_HOST_NOT_ALLOWED');
      const response = await get(url, {
        responseType: 'arraybuffer', timeout: Math.max(1, deadline - Date.now()), signal,
        maxContentLength: RAG_CONFIG.conversation.imageMaxBytes, maxBodyLength: RAG_CONFIG.conversation.imageMaxBytes, maxRedirects: 0,
        validateStatus: status => status >= 200 && status < 400,
        headers: { Accept: 'image/*,application/pdf' }
      });
      if (response.status >= 300) {
        if (!response.headers.location) throw attachmentError('ATTACHMENT_UNAVAILABLE');
        url = new URL(response.headers.location, url).href;
        continue;
      }
      return Buffer.from(response.data);
    }
    throw attachmentError('ATTACHMENT_REDIRECT_LIMIT');
  }, RAG_CONFIG.conversation.attachmentTimeoutMs, 'attachment.download');
}

/** Auto-orient and resize large phone photos; preserve enough detail to read labels/receipts. */
export async function attachmentContent(bytes) {
  if (bytes.subarray(0, 5).toString() === '%PDF-') {
    if (bytes.length > 4_000_000) throw attachmentError('ATTACHMENT_PDF_TOO_LARGE');
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: bytes.toString('base64') } };
  }
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000, animated: false, failOn: 'error' });
    const metadata = await image.metadata();
    if (!['jpeg', 'png', 'webp', 'gif', 'heif'].includes(metadata.format)) throw attachmentError('ATTACHMENT_UNSUPPORTED_FORMAT');
    const buffer = await image.rotate().resize({ width: 2500, height: 2500, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
    if (buffer.length > 3_500_000) throw attachmentError('ATTACHMENT_IMAGE_TOO_LARGE');
    return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buffer.toString('base64') } };
  } catch (error) {
    if (error.code?.startsWith('ATTACHMENT_')) throw error;
    throw attachmentError('ATTACHMENT_UNSUPPORTED_OR_DAMAGED');
  }
}
