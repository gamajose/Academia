const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{15,80}$/;
const DRIVE_MEDIA_PREFIX = '/api/training/drive-media/';
const DRIVE_MEDIA_ROUTE_PATTERN = /^\/api\/training\/drive-media\/([A-Za-z0-9_-]{15,80})(?:\.(mp4|webm|ogv|ogg|mov|m4v|jpg|jpeg|png|gif|webp))?$/i;

const EXTENSION_MIME = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  mov: 'video/quicktime',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp'
};

function isValidDriveFileId(value) {
  return DRIVE_ID_PATTERN.test(String(value || '').trim());
}

function extractGoogleDriveFileId(value) {
  const text = String(value || '').trim();
  if (!text) return '';

  const proxyMatch = text.match(DRIVE_MEDIA_ROUTE_PATTERN);
  if (proxyMatch) return proxyMatch[1];

  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase();
    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = parsed.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{15,80})/);
      if (fileMatch) return fileMatch[1];
      const queryId = parsed.searchParams.get('id');
      if (isValidDriveFileId(queryId)) return queryId;
    }
    if (host === 'drive.usercontent.google.com') {
      const queryId = parsed.searchParams.get('id');
      if (isValidDriveFileId(queryId)) return queryId;
    }
    if (host === 'lh3.googleusercontent.com') {
      const dMatch = parsed.pathname.match(/^\/d\/([A-Za-z0-9_-]{15,80})/);
      if (dMatch) return dMatch[1];
    }
  } catch (_) {
    return '';
  }

  return '';
}

function extractGoogleDriveFolderId(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (isValidDriveFileId(text)) return text;
  try {
    const parsed = new URL(text);
    const match = parsed.pathname.match(/\/folders\/([A-Za-z0-9_-]{15,80})/);
    if (match) return match[1];
    const queryId = parsed.searchParams.get('id');
    if (isValidDriveFileId(queryId)) return queryId;
  } catch (_) {
    return '';
  }
  return '';
}

function buildDriveProxyVideoUrl(fileId, extension = '.mp4') {
  const cleanId = String(fileId || '').trim();
  if (!isValidDriveFileId(cleanId)) return '';
  const cleanExt = String(extension || '.mp4').toLowerCase().replace(/^\.?/, '.');
  return `${DRIVE_MEDIA_PREFIX}${cleanId}${cleanExt}`;
}

function buildDriveImageUrl(fileId) {
  const cleanId = String(fileId || '').trim();
  if (!isValidDriveFileId(cleanId)) return '';
  return `https://lh3.googleusercontent.com/d/${cleanId}`;
}

function buildDriveUpstreamDownloadUrl(fileId) {
  const cleanId = String(fileId || '').trim();
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(cleanId)}&export=download`;
}

function normalizeDriveVideoSource(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith(DRIVE_MEDIA_PREFIX)) return text;
  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase();
    if (host === 'drive.google.com' || host === 'drive.usercontent.google.com') {
      const fileId = extractGoogleDriveFileId(text);
      if (fileId) return buildDriveProxyVideoUrl(fileId, '.mp4');
    }
  } catch (_) {
    return text;
  }
  return text;
}

function isValidDriveProxyPath(value) {
  return DRIVE_MEDIA_ROUTE_PATTERN.test(String(value || '').trim());
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'");
}

function parseEmbeddedFolderHtml(html) {
  const content = String(html || '');
  const regex = /<div class="flip-entry" id="entry-([A-Za-z0-9_-]{15,80})"[\s\S]*?<div class="flip-entry-title">([^<]+)<\/div>/g;
  const seen = new Set();
  const entries = [];
  let match;
  while ((match = regex.exec(content)) !== null) {
    const id = match[1];
    const name = decodeHtmlEntities(match[2]).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, name });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

async function listPublicDriveFolderFiles(folderInput, fetchImpl = fetch) {
  const folderId = extractGoogleDriveFolderId(folderInput);
  if (!folderId) throw new Error('Pasta do Google Drive invalida');
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AcademiaLoboSync/1.0)' }
  });
  if (!response.ok) {
    throw new Error(`Falha ao listar pasta do Google Drive (HTTP ${response.status})`);
  }
  const html = await response.text();
  return parseEmbeddedFolderHtml(html);
}

function fallbackMimeForExtension(ext) {
  const key = String(ext || '').toLowerCase().replace(/^\./, '');
  return EXTENSION_MIME[key] || 'video/mp4';
}

module.exports = {
  DRIVE_ID_PATTERN,
  DRIVE_MEDIA_PREFIX,
  DRIVE_MEDIA_ROUTE_PATTERN,
  isValidDriveFileId,
  extractGoogleDriveFileId,
  extractGoogleDriveFolderId,
  buildDriveProxyVideoUrl,
  buildDriveImageUrl,
  buildDriveUpstreamDownloadUrl,
  normalizeDriveVideoSource,
  isValidDriveProxyPath,
  parseEmbeddedFolderHtml,
  listPublicDriveFolderFiles,
  fallbackMimeForExtension
};
