const { Readable } = require('stream');
const {
  DRIVE_MEDIA_PREFIX,
  DRIVE_MEDIA_ROUTE_PATTERN,
  extractGoogleDriveFileId,
  buildDriveUpstreamDownloadUrl,
  fallbackMimeForExtension
} = require('../lib/googleDriveMedia');

const ALLOWLIST_TTL_MS = 60 * 1000;
const REFRESH_DEBOUNCE_MS = 3 * 1000;
const UPSTREAM_TIMEOUT_MS = 25 * 1000;

let cachedIds = new Set();
let lastLoadedAt = 0;
let lastMissRefreshAt = 0;

function invalidateDriveMediaCache() {
  lastLoadedAt = 0;
  lastMissRefreshAt = 0;
}

async function loadAllowedDriveIds(query) {
  const next = new Set();
  const libraryRows = await query(
    `SELECT video_url, image_url FROM exercise_library
     WHERE video_url LIKE '/api/training/drive-media/%'
        OR image_url LIKE '/api/training/drive-media/%'`
  );
  for (const row of libraryRows.rows || []) {
    const vId = extractGoogleDriveFileId(row.video_url);
    if (vId) next.add(vId);
    const iId = extractGoogleDriveFileId(row.image_url);
    if (iId) next.add(iId);
  }

  try {
    const privateRows = await query(
      `SELECT video_url, image_url FROM student_private_exercises
       WHERE video_url LIKE '/api/training/drive-media/%'
          OR image_url LIKE '/api/training/drive-media/%'`
    );
    for (const row of privateRows.rows || []) {
      const vId = extractGoogleDriveFileId(row.video_url);
      if (vId) next.add(vId);
      const iId = extractGoogleDriveFileId(row.image_url);
      if (iId) next.add(iId);
    }
  } catch (_) {
    // Tabela opcional em ambientes antigos
  }

  cachedIds = next;
  lastLoadedAt = Date.now();
  return cachedIds;
}

async function isDriveFileAllowed(query, fileId) {
  const now = Date.now();
  if (!lastLoadedAt || (now - lastLoadedAt) > ALLOWLIST_TTL_MS) {
    await loadAllowedDriveIds(query);
  }
  if (cachedIds.has(fileId)) return true;

  if ((now - lastMissRefreshAt) > REFRESH_DEBOUNCE_MS) {
    lastMissRefreshAt = now;
    await loadAllowedDriveIds(query);
  }
  return cachedIds.has(fileId);
}

async function handleDriveMediaRoutes(req, res, url, helpers, options = {}) {
  if (!url.pathname.startsWith(DRIVE_MEDIA_PREFIX)) return false;

  const { send, query } = helpers;
  if (!['GET', 'HEAD'].includes(req.method)) {
    return send(res, 405, { error: 'metodo_nao_permitido' });
  }

  const match = url.pathname.match(DRIVE_MEDIA_ROUTE_PATTERN);
  if (!match) {
    return send(res, 400, { error: 'midia_drive_invalida' });
  }

  const fileId = match[1];
  const ext = match[2] || 'mp4';

  const allowed = await isDriveFileAllowed(query, fileId);
  if (!allowed) {
    return send(res, 404, { error: 'midia_nao_encontrada' });
  }

  const etag = `"gdrive-${fileId}"`;
  const rangeHeader = req.headers.range ? String(req.headers.range) : '';
  if (!rangeHeader && req.headers['if-none-match'] === etag) {
    if (typeof res.removeHeader === 'function') res.removeHeader('Cache-Control');
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': 'public, max-age=604800, immutable'
    });
    res.end();
    return true;
  }

  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || UPSTREAM_TIMEOUT_MS);
  const onClientClose = () => controller.abort();
  req.on('close', onClientClose);

  try {
    const upstreamHeaders = {
      'User-Agent': 'Mozilla/5.0 (compatible; AcademiaLoboMedia/1.0)'
    };
    if (rangeHeader) upstreamHeaders.Range = rangeHeader;

    const upstream = await fetchImpl(buildDriveUpstreamDownloadUrl(fileId), {
      method: req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: controller.signal
    });

    if (!upstream.ok && upstream.status !== 206) {
      return send(res, upstream.status === 404 ? 404 : 502, { error: 'midia_drive_indisponivel' });
    }

    const rawContentType = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const isMedia = rawContentType.startsWith('video/') || rawContentType.startsWith('image/');
    const isOctet = rawContentType === 'application/octet-stream' || !rawContentType;
    if (!isMedia && !isOctet) {
      return send(res, 502, { error: 'midia_drive_tipo_invalido' });
    }

    const responseHeaders = {
      'Content-Type': isMedia ? rawContentType : fallbackMimeForExtension(ext),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=604800, immutable',
      ETag: etag,
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff'
    };
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) responseHeaders['Content-Length'] = contentLength;
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) responseHeaders['Content-Range'] = contentRange;

    if (typeof res.removeHeader === 'function') res.removeHeader('Cache-Control');
    res.writeHead(upstream.status === 206 ? 206 : 200, responseHeaders);

    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return true;
    }

    const nodeStream = typeof upstream.body.getReader === 'function'
      ? Readable.fromWeb(upstream.body)
      : upstream.body;

    await new Promise((resolve, reject) => {
      nodeStream.on('error', (err) => {
        if (controller.signal.aborted) return resolve();
        reject(err);
      });
      res.on('error', () => resolve());
      res.on('finish', resolve);
      nodeStream.pipe(res);
    });
    return true;
  } catch (error) {
    if (controller.signal.aborted && res.destroyed) return true;
    if (!res.headersSent) {
      return send(res, 502, { error: 'midia_drive_indisponivel' });
    }
    res.end();
    return true;
  } finally {
    clearTimeout(timer);
    req.off('close', onClientClose);
  }
}

module.exports = { handleDriveMediaRoutes, invalidateDriveMediaCache, loadAllowedDriveIds };
