const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Readable } = require('stream');
process.env.DATABASE_URL ||= 'postgres://localhost/academia_test';
const { validVideoSource, slugifyLevel } = require('../features/trainingRoutes');
const { normalizePermissions, slugifyProfile } = require('../features/accessProfileRoutes');
const { videoSignatureMatches, trainingMediaSignatureMatches, MAX_VIDEO_BYTES } = require('../features/editorRoutes');
const {
  extractGoogleDriveFileId,
  extractGoogleDriveFolderId,
  normalizeDriveVideoSource,
  parseEmbeddedFolderHtml
} = require('../lib/googleDriveMedia');
const { handleDriveMediaRoutes, invalidateDriveMediaCache } = require('../features/driveMediaRoutes');

test('aceita fontes de video http, https, uploads locais e proxy do Google Drive', () => {
  assert.equal(validVideoSource('https://cdn.example.com/treino.mp4'), true);
  assert.equal(validVideoSource('http://videos.example.com/a.webm'), true);
  assert.equal(validVideoSource('/uploads/exercicio-123.mp4'), true);
  assert.equal(validVideoSource('/api/training/drive-media/1uuiYtinkJGV72wAhPT8nbQgBdXeDf1ta.mp4'), true);
  assert.equal(validVideoSource(''), true);
});

test('rejeita fontes de video inseguras ou malformadas', () => {
  assert.equal(validVideoSource('javascript:alert(1)'), false);
  assert.equal(validVideoSource('ftp://example.com/treino.mp4'), false);
  assert.equal(validVideoSource('/uploads/../segredo.mp4'), false);
  assert.equal(validVideoSource('/api/training/drive-media/../segredo.mp4'), false);
  assert.equal(validVideoSource('/api/training/drive-media/curto.mp4'), false);
  assert.equal(validVideoSource('x'.repeat(1001)), false);
});

test('extrai IDs de arquivo/pasta do Google Drive e normaliza URLs', () => {
  const id = '1uuiYtinkJGV72wAhPT8nbQgBdXeDf1ta';
  assert.equal(extractGoogleDriveFileId(`https://drive.google.com/file/d/${id}/view?usp=sharing`), id);
  assert.equal(extractGoogleDriveFileId(`https://drive.usercontent.google.com/download?id=${id}&export=download`), id);
  assert.equal(extractGoogleDriveFileId(`/api/training/drive-media/${id}.mp4`), id);
  assert.equal(normalizeDriveVideoSource(`https://drive.google.com/file/d/${id}/view`), `/api/training/drive-media/${id}.mp4`);
  assert.equal(normalizeDriveVideoSource('https://cdn.example.com/video.mp4'), 'https://cdn.example.com/video.mp4');
  assert.equal(
    extractGoogleDriveFolderId('https://drive.google.com/drive/folders/1cfClGsWAlxW3QZzL39IG21B23IpmWegl?usp=drive_link'),
    '1cfClGsWAlxW3QZzL39IG21B23IpmWegl'
  );
});

test('interpreta listagem de pasta publica do Google Drive', () => {
  const sampleHtml = `
    <div class="flip-entry" id="entry-1uuiYtinkJGV72wAhPT8nbQgBdXeDf1ta"><div class="flip-entry-title">Abdominal (Com Peso).mp4</div></div>
    <div class="flip-entry" id="entry-15E0fl-nHtqh0MkKtaEHXJ-f2JVy1tABf"><div class="flip-entry-title">Bicicleta &amp; Ar.jpg</div></div>
  `;
  const entries = parseEmbeddedFolderHtml(sampleHtml);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], { id: '1uuiYtinkJGV72wAhPT8nbQgBdXeDf1ta', name: 'Abdominal (Com Peso).mp4' });
  assert.deepEqual(entries[1], { id: '15E0fl-nHtqh0MkKtaEHXJ-f2JVy1tABf', name: 'Bicicleta & Ar.jpg' });
});

test('proxy do Google Drive valida allowlist e transmite 206 Partial Content', async () => {
  invalidateDriveMediaCache();
  const allowedId = '1uuiYtinkJGV72wAhPT8nbQgBdXeDf1ta';
  const query = async (sql) => {
    if (sql.includes('exercise_library')) {
      return { rows: [{ video_url: `/api/training/drive-media/${allowedId}.mp4`, image_url: null }] };
    }
    return { rows: [] };
  };

  function makeRes() {
    const chunks = [];
    const res = new EventEmitter();
    res.headers = {};
    res.statusCode = null;
    res.headersSent = false;
    res.removeHeader = (k) => { delete res.headers[k.toLowerCase()]; };
    res.writeHead = (status, headers = {}) => {
      res.statusCode = status;
      res.headersSent = true;
      for (const [k, v] of Object.entries(headers)) res.headers[k.toLowerCase()] = v;
    };
    res.write = (chunk) => { chunks.push(Buffer.from(chunk)); return true; };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      res.body = Buffer.concat(chunks);
      res.emit('finish');
    };
    return res;
  }

  const send = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
    return true;
  };

  // ID nao cadastrado deve retornar 404
  const req404 = Object.assign(new EventEmitter(), { method: 'GET', headers: {} });
  const res404 = makeRes();
  await handleDriveMediaRoutes(req404, res404, new URL('http://localhost/api/training/drive-media/1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1.mp4'), { send, query });
  assert.equal(res404.statusCode, 404);

  // ID cadastrado com Range retorna 206 e video/mp4
  const req206 = Object.assign(new EventEmitter(), { method: 'GET', headers: { range: 'bytes=0-7' } });
  const res206 = makeRes();
  const mockFetch = async () => ({
    ok: true,
    status: 206,
    headers: new Headers({
      'content-type': 'video/mp4',
      'content-length': '8',
      'content-range': 'bytes 0-7/100'
    }),
    body: Readable.from([Buffer.from('0000ftyp')])
  });
  await handleDriveMediaRoutes(req206, res206, new URL(`http://localhost/api/training/drive-media/${allowedId}.mp4`), { send, query }, { fetchImpl: mockFetch });
  assert.equal(res206.statusCode, 206);
  assert.equal(res206.headers['content-type'], 'video/mp4');
  assert.equal(res206.headers['content-range'], 'bytes 0-7/100');
  assert.equal(res206.body.toString('utf8'), '0000ftyp');

  // Resposta text/html do Google deve ser rejeitada com 502
  const reqHtml = Object.assign(new EventEmitter(), { method: 'GET', headers: {} });
  const resHtml = makeRes();
  const mockHtmlFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    body: Readable.from([Buffer.from('<html>blocked</html>')])
  });
  await handleDriveMediaRoutes(reqHtml, resHtml, new URL(`http://localhost/api/training/drive-media/${allowedId}.mp4`), { send, query }, { fetchImpl: mockHtmlFetch });
  assert.equal(resHtml.statusCode, 502);
});

test('valida assinaturas dos formatos de video aceitos', () => {
  const mp4 = Buffer.alloc(16);
  mp4.write('ftyp', 4, 'ascii');
  assert.equal(videoSignatureMatches(mp4, 'video/mp4'), true);
  assert.equal(videoSignatureMatches(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), 'video/webm'), true);
  assert.equal(videoSignatureMatches(Buffer.from('OggS'), 'video/ogg'), true);
  assert.equal(videoSignatureMatches(Buffer.from('not-a-video'), 'video/mp4'), false);
  assert.equal(MAX_VIDEO_BYTES, 50 * 1024 * 1024);
});

test('valida GIF como demonstracao animada de exercicio', () => {
  assert.equal(trainingMediaSignatureMatches(Buffer.from('GIF89a'), 'image/gif'), true);
  assert.equal(trainingMediaSignatureMatches(Buffer.from('not-a-gif'), 'image/gif'), false);
  assert.equal(trainingMediaSignatureMatches(Buffer.from('OggS'), 'video/ogg'), true);
});

test('cria slug seguro para niveis personalizados', () => {
  assert.equal(slugifyLevel('Força e Hipertrofia'), 'forca-e-hipertrofia');
  assert.equal(slugifyLevel('  Nível 2  '), 'nivel-2');
  assert.equal(slugifyLevel('!!!'), '');
});

test('cria perfil configuravel com permissoes explicitas', () => {
  assert.equal(slugifyProfile('Operação de Acesso'), 'operacao-de-acesso');
  const permissions = normalizePermissions({ finance: true, training: false }, 'staff');
  assert.equal(permissions.finance, true);
  assert.equal(permissions.training, false);
  assert.equal(permissions.members, false);
});
