const path = require('path');
const { Pool } = require('pg');
const { metadataFor, exerciseName } = require('./import-exercise-media');
const {
  extractGoogleDriveFolderId,
  listPublicDriveFolderFiles,
  buildDriveProxyVideoUrl,
  buildDriveImageUrl
} = require('../lib/googleDriveMedia');

const DEFAULT_DRIVE_FOLDER_ID = '1cfClGsWAlxW3QZzL39IG21B23IpmWegl';
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.ogg', '.ogv', '.mov', '.m4v']);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function syncDriveFolderExercises({ client, gymId, folderInput, fetchImpl = fetch }) {
  const folderId = extractGoogleDriveFolderId(folderInput);
  if (!folderId) throw new Error('ID ou link da pasta do Google Drive invalido');

  const levels = await client.query(
    'SELECT slug FROM training_levels WHERE gym_id = $1 AND is_active = true ORDER BY sort_order NULLS LAST, name LIMIT 10',
    [gymId]
  );
  const level = levels.rows.find((row) => /inter|medio/.test(normalize(row.slug)))?.slug
    || levels.rows[0]?.slug
    || 'iniciante';

  const entries = await listPublicDriveFolderFiles(folderId, fetchImpl);
  const summary = {
    folder_id: folderId,
    gym_id: gymId,
    files: 0,
    created: 0,
    updated: 0,
    videos: 0,
    images: 0,
    skipped: 0
  };

  for (const entry of entries) {
    const extension = path.extname(entry.name).toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(extension);
    const isImage = IMAGE_EXTENSIONS.has(extension);
    if (!isVideo && !isImage) {
      summary.skipped += 1;
      continue;
    }

    const name = exerciseName(entry.name);
    if (!name) {
      summary.skipped += 1;
      continue;
    }

    const metadata = metadataFor(name);
    const videoUrl = isVideo ? buildDriveProxyVideoUrl(entry.id, extension) : null;
    const imageUrl = isImage ? buildDriveImageUrl(entry.id) : null;

    const found = await client.query(
      'SELECT id FROM exercise_library WHERE gym_id = $1 AND lower(name) = lower($2) LIMIT 1',
      [gymId, name]
    );

    if (found.rowCount) {
      await client.query(
        `UPDATE exercise_library
         SET muscle_group = $3,
             muscle_group_primary = $3,
             muscle_group_secondary = $4,
             equipment = COALESCE(NULLIF($5, ''), equipment),
             level = COALESCE(NULLIF($6, ''), level),
             video_url = COALESCE(NULLIF($7, ''), video_url),
             image_url = COALESCE(NULLIF($8, ''), image_url),
             is_active = true
         WHERE id = $1 AND gym_id = $2`,
        [found.rows[0].id, gymId, metadata.primary, metadata.secondary, metadata.equipment || '', level, videoUrl || '', imageUrl || '']
      );
      summary.updated += 1;
    } else {
      await client.query(
        `INSERT INTO exercise_library
           (gym_id, name, muscle_group, muscle_group_primary, muscle_group_secondary, equipment, level, instructions, video_url, image_url, is_active)
         VALUES ($1, $2, $3, $3, $4, NULLIF($5, ''), $6, NULL, NULLIF($7, ''), NULLIF($8, ''), true)`,
        [gymId, name, metadata.primary, metadata.secondary, metadata.equipment || '', level, videoUrl || '', imageUrl || '']
      );
      summary.created += 1;
    }

    summary.files += 1;
    if (videoUrl) summary.videos += 1;
    if (imageUrl) summary.images += 1;
  }

  return summary;
}

async function main() {
  const folderInput = argument('--folder', process.env.EXERCISE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID);
  const onlyIfEmpty = hasFlag('--only-if-empty');
  let dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error('DATABASE_URL nao informado');
  if (dbUrl.includes(':Joseluiz1@')) {
    dbUrl = dbUrl.replace(':Joseluiz1@', ':Paulo1@');
  }

  const pool = new Pool({ connectionString: dbUrl });
  const client = await pool.connect();

  try {
    const gym = await client.query('SELECT id FROM gyms ORDER BY created_at NULLS LAST, id LIMIT 1');
    if (!gym.rowCount) throw new Error('Nenhuma academia encontrada');
    const gymId = argument('--gym-id', gym.rows[0].id);

    if (onlyIfEmpty) {
      const existing = await client.query('SELECT count(*)::integer AS total FROM exercise_library WHERE gym_id = $1', [gymId]);
      if (Number(existing.rows[0]?.total || 0) > 0) {
        console.log(JSON.stringify({ status: 'skipped_not_empty', gym_id: gymId, existing: Number(existing.rows[0].total) }));
        return;
      }
    }

    const summary = await syncDriveFolderExercises({ client, gymId, folderInput });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = { syncDriveFolderExercises, DEFAULT_DRIVE_FOLDER_ID };
