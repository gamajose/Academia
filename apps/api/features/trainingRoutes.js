const { recordAudit } = require('../lib/audit');
const { normalizeLevel } = require('./trainingRules');
const { hasModulePermission } = require('../lib/accessControl');
const { reviewTrainingPlan, decideTrainingReview } = require('../services/trainingReviewService');
const { isValidDriveProxyPath, normalizeDriveVideoSource } = require('../lib/googleDriveMedia');
const { invalidateDriveMediaCache } = require('./driveMediaRoutes');
const { syncDriveFolderExercises, DEFAULT_DRIVE_FOLDER_ID } = require('../scripts/import-exercise-drive');

function canManageTrainingLevels(user) {
  return hasModulePermission(user, 'training');
}

function slugifyLevel(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function resolveTrainingLevel(query, gymId, value) {
  const requested = String(value || '').trim().toLowerCase();
  const result = await query(
    'SELECT slug FROM training_levels WHERE gym_id = $1 AND lower(slug) = $2 AND is_active = true LIMIT 1',
    [gymId, requested]
  );
  return result.rows[0]?.slug || normalizeLevel(requested);
}

function validVideoSource(value) {
  const text = String(value || '').trim();
  if (!text) return true;
  if (text.startsWith('/uploads/')) {
    const relative = text.slice('/uploads/'.length);
    return /^[A-Za-z0-9._/-]+$/.test(relative) && !relative.split('/').includes('..');
  }
  if (text.startsWith('/api/training/drive-media/')) {
    return isValidDriveProxyPath(text);
  }
  try {
    const parsed = new URL(text);
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch (_) {
    return false;
  }
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

async function handleTrainingRoutes(req, res, user, url, helpers) {
  const { send, body, query } = helpers;
  if (!url.pathname.startsWith('/api/training')) return false;

  if (req.method === 'GET' && url.pathname === '/api/training/levels') {
    const visibility = canManageTrainingLevels(user) ? '' : ' AND is_active = true';
    const result = await query(
      `SELECT id, slug, name, sort_order, is_active, created_at, updated_at
       FROM training_levels WHERE gym_id = $1${visibility} ORDER BY sort_order, name`,
      [user.gym_id]
    );
    return send(res, 200, { data: result.rows });
  }

  if (req.method === 'POST' && url.pathname === '/api/training/levels') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    const name = String(input.name || '').trim();
    const slug = slugifyLevel(name);
    if (name.length < 2 || name.length > 60 || !slug) return send(res, 400, { error: 'nivel_invalido' });
    const duplicate = await query('SELECT id FROM training_levels WHERE gym_id = $1 AND (lower(name) = lower($2) OR lower(slug) = lower($3)) LIMIT 1', [user.gym_id, name, slug]);
    if (duplicate.rowCount) return send(res, 409, { error: 'nivel_ja_cadastrado' });
    const order = await query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS next_order FROM training_levels WHERE gym_id = $1', [user.gym_id]);
    const result = await query(
      'INSERT INTO training_levels (gym_id, slug, name, sort_order) VALUES ($1, $2, $3, $4) RETURNING id, slug, name, sort_order, is_active, created_at, updated_at',
      [user.gym_id, slug, name, Number(order.rows[0]?.next_order || 10)]
    );
    await recordAudit(user, 'create', 'training_level', result.rows[0].id, { name });
    return send(res, 201, result.rows[0]);
  }

  if (req.method === 'POST' && url.pathname === '/api/training/levels/update') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    const name = String(input.name || '').trim();
    if (!input.id || name.length < 2 || name.length > 60) return send(res, 400, { error: 'nivel_invalido' });
    const duplicate = await query('SELECT id FROM training_levels WHERE gym_id = $1 AND lower(name) = lower($2) AND id <> $3 LIMIT 1', [user.gym_id, name, input.id]);
    if (duplicate.rowCount) return send(res, 409, { error: 'nivel_ja_cadastrado' });
    if (input.is_active === false) {
      const active = await query('SELECT count(*)::integer AS total FROM training_levels WHERE gym_id = $1 AND is_active = true AND id <> $2', [user.gym_id, input.id]);
      if (Number(active.rows[0]?.total || 0) < 1) return send(res, 400, { error: 'mantenha_um_nivel_ativo' });
    }
    const result = await query(
      `UPDATE training_levels SET name = $3, is_active = $4, updated_at = now()
       WHERE id = $1 AND gym_id = $2
       RETURNING id, slug, name, sort_order, is_active, created_at, updated_at`,
      [input.id, user.gym_id, name, input.is_active !== false]
    );
    if (!result.rowCount) return send(res, 404, { error: 'nivel_nao_encontrado' });
    await recordAudit(user, 'update', 'training_level', result.rows[0].id, { name, is_active: result.rows[0].is_active });
    return send(res, 200, result.rows[0]);
  }

  if (req.method === 'DELETE' && url.pathname === '/api/training/levels') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    if (!input.id) return send(res, 400, { error: 'nivel_id_obrigatorio' });
    const referenced = await query(
      `SELECT count(*)::integer AS total FROM (
         SELECT id FROM exercise_library WHERE gym_id = $1 AND level = (SELECT slug FROM training_levels WHERE id = $2 AND gym_id = $1)
         UNION ALL
         SELECT id FROM member_training_profiles WHERE gym_id = $1 AND level = (SELECT slug FROM training_levels WHERE id = $2 AND gym_id = $1)
         UNION ALL
         SELECT id FROM workout_plans WHERE gym_id = $1 AND level = (SELECT slug FROM training_levels WHERE id = $2 AND gym_id = $1)
       ) references_found`,
      [user.gym_id, input.id]
    );
    if (Number(referenced.rows[0]?.total || 0) > 0) return send(res, 409, { error: 'nivel_em_uso' });
    const active = await query('SELECT count(*)::integer AS total FROM training_levels WHERE gym_id = $1 AND is_active = true AND id <> $2', [user.gym_id, input.id]);
    if (Number(active.rows[0]?.total || 0) < 1) return send(res, 400, { error: 'mantenha_um_nivel_ativo' });
    const result = await query('DELETE FROM training_levels WHERE id = $1 AND gym_id = $2 RETURNING id, name', [input.id, user.gym_id]);
    if (!result.rowCount) return send(res, 404, { error: 'nivel_nao_encontrado' });
    await recordAudit(user, 'delete', 'training_level', result.rows[0].id, { name: result.rows[0].name });
    return send(res, 200, { status: 'nivel_excluido' });
  }

  if (req.method === 'GET' && url.pathname === '/api/training/advanced/detail') {
    const planId = url.searchParams.get('plan_id');
    if (!planId) return send(res, 400, { error: 'plan_id_obrigatorio' });
    const plan = await query('SELECT id, member_id, name, level, goal, status, starts_at, current_date - starts_at AS age_days FROM workout_plans WHERE id = $1 AND gym_id = $2 LIMIT 1', [planId, user.gym_id]);
    if (!plan.rowCount) return send(res, 404, { error: 'ficha_nao_encontrada' });
    const days = await query('SELECT id, weekday, title, notes FROM workout_days WHERE gym_id = $1 AND plan_id = $2 ORDER BY weekday, created_at', [user.gym_id, planId]);
    const exercises = await query(
      `SELECT we.id, we.sets, we.reps, we.rest_seconds, we.load_hint, we.notes, wd.id AS workout_day_id, wd.weekday, wd.title AS day_title, e.id AS exercise_id, e.name AS exercise_name, e.muscle_group, e.muscle_group_primary, e.muscle_group_secondary, e.video_url, e.instructions
       FROM workout_exercises we INNER JOIN workout_days wd ON wd.id = we.workout_day_id INNER JOIN exercise_library e ON e.id = we.exercise_id
       WHERE we.gym_id = $1 AND wd.plan_id = $2 ORDER BY wd.weekday, we.order_index`,
      [user.gym_id, planId]
    );
    return send(res, 200, { plan: plan.rows[0], days: days.rows, exercises: exercises.rows });
  }

  if (req.method === 'POST' && url.pathname === '/api/training/advanced/review') {
    const input = await body(req);
    try {
      const review = await reviewTrainingPlan({ query, user, planId: input.plan_id });
      return send(res, 201, review);
    } catch (error) {
      if (error?.statusCode) return send(res, error.statusCode, { error: error.code || error.message });
      throw error;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/training/advanced/review/feedback') {
    const input = await body(req);
    if (!input.review_id || !['accepted', 'rejected'].includes(input.decision)) return send(res, 400, { error: 'dados_invalidos' });
    if (String(input.recommendation_key || 'plan_review') === 'plan_review') {
      try {
        const decision = await decideTrainingReview(query, user, input.review_id, input.decision === 'accepted' ? 'approved' : 'rejected', input.notes);
        return send(res, 200, decision);
      } catch (error) {
        if (error?.statusCode) return send(res, error.statusCode, { error: error.code || error.message });
        throw error;
      }
    }
    const review = await query('SELECT id, member_id, plan_id FROM workout_ai_reviews WHERE id = $1 AND gym_id = $2 LIMIT 1', [input.review_id, user.gym_id]);
    if (!review.rowCount) return send(res, 404, { error: 'analise_nao_encontrada' });
    const saved = await query('INSERT INTO ai_recommendation_feedback (gym_id, review_id, member_id, plan_id, recommendation_key, actor_user_id, decision, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [user.gym_id, input.review_id, review.rows[0].member_id, review.rows[0].plan_id, String(input.recommendation_key || 'review'), user.sub, input.decision, String(input.notes || '').slice(0, 1000) || null]);
    return send(res, 201, saved.rows[0]);
  }

  if (req.method === 'POST' && url.pathname === '/api/training/goals/status') {
    const input = await body(req);
    const allowed = ['active', 'completed', 'cancelled'];
    if (!input.goal_id || !allowed.includes(input.status)) return send(res, 400, { error: 'dados_invalidos' });
    const result = await query('UPDATE member_goals SET status = $3, updated_at = now() WHERE id = $1 AND gym_id = $2 RETURNING *', [input.goal_id, user.gym_id, input.status]);
    if (!result.rowCount) return send(res, 404, { error: 'meta_nao_encontrada' });
    await recordAudit(user, 'update_status', 'member_goal', result.rows[0].id, { status: input.status });
    return send(res, 200, result.rows[0]);
  }

  if (req.method === 'POST' && url.pathname === '/api/training/assessments/update') {
    const input = await body(req);
    if (!input.assessment_id) return send(res, 400, { error: 'assessment_id_obrigatorio' });
    const result = await query(
      `UPDATE member_assessments SET weight_kg = COALESCE($3, weight_kg), body_fat_percent = COALESCE($4, body_fat_percent), waist_cm = COALESCE($5, waist_cm), notes = COALESCE($6, notes)
       WHERE id = $1 AND gym_id = $2 RETURNING *`,
      [input.assessment_id, user.gym_id, numberOrNull(input.weight_kg), numberOrNull(input.body_fat_percent), numberOrNull(input.waist_cm), input.notes || null]
    );
    if (!result.rowCount) return send(res, 404, { error: 'avaliacao_nao_encontrada' });
    await recordAudit(user, 'update', 'member_assessment', result.rows[0].id, { member_id: result.rows[0].member_id });
    return send(res, 200, result.rows[0]);
  }

  if (req.method === 'GET' && url.pathname === '/api/training/exercises') {
    const result = await query('SELECT id, name, muscle_group, muscle_group_primary, muscle_group_secondary, equipment, level, instructions, video_url, image_url, is_active, created_at FROM exercise_library WHERE gym_id = $1 ORDER BY muscle_group_primary NULLS LAST, muscle_group, name', [user.gym_id]);
    return send(res, 200, { data: result.rows });
  }

  if (req.method === 'POST' && url.pathname === '/api/training/exercises') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    const primaryMuscle = String(input.muscle_group_primary || input.muscle_group || '').trim();
    const secondaryMuscle = String(input.muscle_group_secondary || '').trim();
    if (!input.name || !primaryMuscle) return send(res, 400, { error: 'dados_invalidos' });
    const videoUrl = normalizeDriveVideoSource(input.video_url);
    if (videoUrl.length > 1000 || !validVideoSource(videoUrl)) return send(res, 400, { error: 'video_invalido' });
    const level = await resolveTrainingLevel(query, user.gym_id, input.level);
    const imageUrl = String(input.image_url || '').trim();
    if (imageUrl.length > 1000) return send(res, 400, { error: 'imagem_invalida' });
    const result = await query('INSERT INTO exercise_library (gym_id, name, muscle_group, muscle_group_primary, muscle_group_secondary, equipment, level, instructions, video_url, image_url) VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, NULLIF($9, \'\')) RETURNING id, name, muscle_group, muscle_group_primary, muscle_group_secondary, equipment, level, instructions, video_url, image_url, is_active', [user.gym_id, input.name, primaryMuscle, secondaryMuscle || null, input.equipment || null, level, input.instructions || null, videoUrl || null, imageUrl]);
    invalidateDriveMediaCache();
    await recordAudit(user, 'create', 'exercise', result.rows[0].id, { name: result.rows[0].name });
    return send(res, 201, result.rows[0]);
  }

  if (req.method === 'POST' && url.pathname === '/api/training/exercises/update') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    const primaryMuscle = String(input.muscle_group_primary || input.muscle_group || '').trim();
    const secondaryMuscle = String(input.muscle_group_secondary || '').trim();
    const name = String(input.name || '').trim();
    if (!input.id || name.length < 2 || name.length > 160 || !primaryMuscle) return send(res, 400, { error: 'dados_invalidos' });
    const videoUrl = normalizeDriveVideoSource(input.video_url);
    if (videoUrl.length > 1000 || !validVideoSource(videoUrl)) return send(res, 400, { error: 'video_invalido' });
    const level = await resolveTrainingLevel(query, user.gym_id, input.level);
    const result = await query(
      `UPDATE exercise_library
       SET name = $3, muscle_group = $4, muscle_group_primary = $4, muscle_group_secondary = NULLIF($5, ''),
           equipment = NULLIF($6, ''), level = $7, instructions = NULLIF($8, ''), video_url = NULLIF($9, ''), image_url = COALESCE(NULLIF($10, ''), image_url),
           is_active = $11
       WHERE id = $1 AND gym_id = $2
       RETURNING id, name, muscle_group, muscle_group_primary, muscle_group_secondary, equipment, level, instructions, video_url, image_url, is_active`,
      [input.id, user.gym_id, name, primaryMuscle, secondaryMuscle, String(input.equipment || '').trim(), level, String(input.instructions || '').trim(), videoUrl, String(input.image_url || '').trim(), input.is_active !== false]
    );
    if (!result.rowCount) return send(res, 404, { error: 'exercicio_nao_encontrado' });
    invalidateDriveMediaCache();
    await recordAudit(user, 'update', 'exercise', result.rows[0].id, { name: result.rows[0].name, is_active: result.rows[0].is_active });
    return send(res, 200, result.rows[0]);
  }

  if (req.method === 'DELETE' && url.pathname === '/api/training/exercises') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    if (!input.id) return send(res, 400, { error: 'exercicio_id_obrigatorio' });
    const result = await query(
      `UPDATE exercise_library SET is_active = false
       WHERE id = $1 AND gym_id = $2
       RETURNING id, name`,
      [input.id, user.gym_id]
    );
    if (!result.rowCount) return send(res, 404, { error: 'exercicio_nao_encontrado' });
    await recordAudit(user, 'deactivate', 'exercise', result.rows[0].id, { name: result.rows[0].name });
    return send(res, 200, { status: 'exercicio_desativado', ...result.rows[0] });
  }

  if (req.method === 'POST' && url.pathname === '/api/training/exercises/sync-drive') {
    if (!canManageTrainingLevels(user)) return send(res, 403, { error: 'sem_permissao' });
    const input = await body(req);
    const folderInput = String(input.folder || process.env.EXERCISE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID).trim();
    try {
      const summary = await syncDriveFolderExercises({
        client: { query },
        gymId: user.gym_id,
        folderInput
      });
      invalidateDriveMediaCache();
      await recordAudit(user, 'sync_drive', 'exercise_library', user.gym_id, {
        folder_id: summary.folder_id,
        files: summary.files,
        created: summary.created,
        updated: summary.updated
      });
      return send(res, 200, summary);
    } catch (error) {
      return send(res, 400, { error: error.message || 'falha_sincronizacao_drive' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/training/profile') {
    const input = await body(req);
    if (!input.member_id) return send(res, 400, { error: 'member_id_obrigatorio' });
    const member = await query('SELECT id FROM members WHERE id = $1 AND gym_id = $2', [input.member_id, user.gym_id]);
    if (!member.rowCount) return send(res, 404, { error: 'aluno_nao_encontrado' });
    const result = await query(
      `INSERT INTO member_training_profiles (gym_id, member_id, level, goal, restrictions, training_days_per_week)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (gym_id, member_id) DO UPDATE SET level = EXCLUDED.level, goal = EXCLUDED.goal, restrictions = EXCLUDED.restrictions, training_days_per_week = EXCLUDED.training_days_per_week, updated_at = now()
       RETURNING id, member_id, level, goal, restrictions, training_days_per_week, updated_at`,
      [user.gym_id, input.member_id, await resolveTrainingLevel(query, user.gym_id, input.level), input.goal || null, input.restrictions || null, Number(input.training_days_per_week || 3)]
    );
    await recordAudit(user, 'upsert', 'training_profile', result.rows[0].id, { member_id: input.member_id, level: result.rows[0].level });
    return send(res, 200, result.rows[0]);
  }

  if (req.method === 'GET' && url.pathname === '/api/training/profile') {
    const memberId = url.searchParams.get('member_id');
    if (!memberId) return send(res, 400, { error: 'member_id_obrigatorio' });
    const result = await query('SELECT id, member_id, level, goal, restrictions, training_days_per_week, updated_at FROM member_training_profiles WHERE gym_id = $1 AND member_id = $2 LIMIT 1', [user.gym_id, memberId]);
    return send(res, 200, result.rows[0] || null);
  }

  return false;
}

module.exports = { handleTrainingRoutes, validVideoSource, canManageTrainingLevels, slugifyLevel, resolveTrainingLevel };
