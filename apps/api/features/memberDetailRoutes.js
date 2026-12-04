const Busboy = require('busboy');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { recordAudit } = require('../lib/audit');
const { digits, nullable, validEmail, validPhone, medicalAttachmentSignatureMatches, safeUploadLocation } = require('../lib/memberValidation');
const { hashPassword, validatePassword } = require('../lib/security');
const { sendTransactionalEmail } = require('../lib/mailer');
const { createPixPayment, getMercadoPagoPayment, createPaypalOrder, capturePaypalOrder } = require('../lib/paymentProviders');
const { confirmEnrollmentPayment, confirmEnrollmentEmail } = require('../lib/enrollmentPayment');
const { sanitizeRichFields } = require('../lib/richContent');
const { ensureOfflineCredential } = require('./accessRoutes');

const ADMIN_DEFAULT_STUDENT_PASSWORD = process.env.ADMIN_DEFAULT_STUDENT_PASSWORD || 'Lobo1234';
const MAX_MEDICAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MEDICAL_ATTACHMENT_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};
const medicalUploadRoot = path.resolve(process.env.EDITOR_UPLOAD_DIR || path.resolve(__dirname, '../../web/uploads'));

function handleMedicalAttachmentUpload(req, res, helpers) {
  const { send } = helpers;
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('multipart/form-data')) {
    return send(res, 415, { error: 'multipart_obrigatorio' });
  }
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength && contentLength > MAX_MEDICAL_ATTACHMENT_BYTES + 1024 * 1024) {
    return send(res, 413, { error: 'arquivo_muito_grande' });
  }

  return new Promise((resolve) => {
    let settled = false;
    let filePath = null;
    let fileName = null;
    let originalName = null;
    let fileMime = null;
    let fileSize = 0;
    let fileError = null;
    let writeDone = Promise.resolve();

    const finish = async (status, data) => {
      if (settled) return;
      settled = true;
      if (status !== 201 && filePath) {
        await fs.promises.unlink(filePath).catch(() => {});
      }
      resolve(send(res, status, data));
    };

    let parser;
    try {
      parser = Busboy({
        headers: req.headers,
        limits: { fileSize: MAX_MEDICAL_ATTACHMENT_BYTES, files: 1, fields: 4 }
      });
    } catch (_) {
      return finish(400, { error: 'upload_invalido' });
    }

    parser.on('file', (fieldName, file, info) => {
      if (fieldName !== 'file' || fileName) {
        file.resume();
        return;
      }
      const extension = MEDICAL_ATTACHMENT_TYPES[info.mimeType];
      if (!extension) {
        fileError = 'formato_de_anexo_invalido';
        file.resume();
        return;
      }
      fileMime = info.mimeType;
      originalName = String(info.filename || `atestado.${extension}`).replace(/[\r\n]/g, '').slice(0, 180);
      fileName = `medical-${crypto.randomUUID()}.${extension}`;
      filePath = path.join(medicalUploadRoot, fileName);
      const output = fs.createWriteStream(filePath, { flags: 'wx' });
      writeDone = new Promise((resolveWrite, rejectWrite) => {
        output.once('finish', resolveWrite);
        output.once('error', rejectWrite);
        file.once('error', rejectWrite);
      });
      file.on('data', (chunk) => { fileSize += chunk.length; });
      file.once('limit', () => { fileError = 'arquivo_muito_grande'; });
      file.pipe(output);
    });
    parser.once('filesLimit', () => { fileError = 'apenas_um_arquivo_por_vez'; });
    parser.once('error', () => { fileError = fileError || 'upload_invalido'; });
    parser.once('finish', async () => {
      try {
        await writeDone;
        if (fileError) return finish(400, { error: fileError });
        if (!fileName || !filePath) return finish(400, { error: 'arquivo_obrigatorio' });
        if (fileSize < 1 || fileSize > MAX_MEDICAL_ATTACHMENT_BYTES) return finish(400, { error: 'arquivo_muito_grande' });
        const content = await fs.promises.readFile(filePath);
        if (!medicalAttachmentSignatureMatches(content, fileMime)) {
          return finish(400, { error: 'arquivo_invalido' });
        }
        return finish(201, {
          location: `/uploads/${fileName}`,
          name: originalName || fileName,
          mime_type: fileMime,
          size_bytes: fileSize
        });
      } catch (_) {
        return finish(500, { error: 'falha_no_upload' });
      }
    });

    fs.promises.mkdir(medicalUploadRoot, { recursive: true })
      .then(() => req.pipe(parser))
      .catch(() => finish(500, { error: 'pasta_de_upload_indisponivel' }));
  });
}

function code() {
  return `ACAD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

async function handleMemberDetailRoutes(req, res, user, url, helpers) {
  const { send, body, query } = helpers;

  if (req.method === 'POST' && url.pathname === '/api/members/detail/medical-attachment') {
    const allowedRoles = ['owner', 'admin', 'staff'];
    if (!user || !allowedRoles.includes(user.role)) return send(res, 403, { error: 'sem_permissao' });
    return handleMedicalAttachmentUpload(req, res, helpers);
  }

  if (req.method === 'GET' && url.pathname === '/api/members/detail') {
    const result = await query(
      `SELECT m.id, m.name, m.email, m.phone, m.phone_country_code, m.status, m.photo_url, m.birth_date,
        m.document, m.cpf, m.rg, m.address, m.postal_code, m.street, m.address_number,
        m.address_complement, m.neighborhood, m.city, m.state, m.country,
        m.emergency_contact, m.emergency_contact_name, m.emergency_contact_phone,
        m.allergies, m.medical_notes, m.nutrition_notes, m.objective, m.notes,
        m.has_medical_pendency, m.has_medical_certificate, m.medical_certificate_url,
        m.medical_certificate_name, m.medical_certificate_mime,
        m.medical_certificate_issued_at::text AS medical_certificate_issued_at,
        m.medical_certificate_expires_at::text AS medical_certificate_expires_at,
        m.medical_certificate_doctor, m.medical_certificate_notes,
        m.due_day, m.enrollment_date::text AS enrollment_date,
        ms.id AS membership_id, ms.status AS membership_status, ms.plan_id,
        ms.starts_at::text AS starts_at, ms.due_day AS membership_due_day,
        p.name AS plan_name,
        COALESCE(SUM(pay.amount_cents) FILTER (WHERE pay.status IN ('pending', 'overdue')), 0) AS pending_amount_cents,
        COALESCE(SUM(pay.amount_cents) FILTER (WHERE pay.status IN ('pending', 'overdue') AND pay.due_date < current_date), 0) AS overdue_amount_cents,
        (SELECT max(a.assessment_date) FROM member_assessments a WHERE a.gym_id = m.gym_id AND a.member_id = m.id) AS latest_assessment_date,
        (SELECT wp.id FROM workout_plans wp WHERE wp.gym_id = m.gym_id AND wp.member_id = m.id AND wp.status = 'active' ORDER BY wp.starts_at DESC, wp.created_at DESC LIMIT 1) AS training_plan_id,
        (SELECT wp.name FROM workout_plans wp WHERE wp.gym_id = m.gym_id AND wp.member_id = m.id AND wp.status = 'active' ORDER BY wp.starts_at DESC, wp.created_at DESC LIMIT 1) AS training_plan_name,
        (SELECT current_date - wp.starts_at FROM workout_plans wp WHERE wp.gym_id = m.gym_id AND wp.member_id = m.id AND wp.status = 'active' ORDER BY wp.starts_at DESC, wp.created_at DESC LIMIT 1) AS training_plan_age_days,
        (SELECT count(*) FROM workout_exercises we INNER JOIN workout_days wd ON wd.id = we.workout_day_id INNER JOIN workout_plans wp ON wp.id = wd.plan_id WHERE we.gym_id = m.gym_id AND wp.member_id = m.id AND wp.status = 'active') AS training_exercise_count
       FROM members m
       LEFT JOIN memberships ms ON ms.member_id = m.id AND ms.gym_id = m.gym_id AND ms.status = 'active'
       LEFT JOIN plans p ON p.id = ms.plan_id
       LEFT JOIN payments pay ON pay.member_id = m.id AND pay.gym_id = m.gym_id
       WHERE m.gym_id = $1
       GROUP BY m.id, ms.id, p.name, ms.plan_id, ms.starts_at, ms.due_day, m.due_day, m.enrollment_date
       ORDER BY m.created_at DESC`,
      [user.gym_id]
    );
    return send(res, 200, { data: result.rows });
  }

  if (req.method === 'POST' && url.pathname === '/api/members/detail/save') {
    const input = await body(req);
    let rich;
    try { rich = sanitizeRichFields(input, ['allergies', 'medical_notes', 'nutrition_notes', 'objective', 'notes', 'medical_certificate_notes']); } catch (error) { return send(res, 400, { error: error.code || 'conteudo_invalido', field: error.field }); }
    if (!input.name) return send(res, 400, { error: 'nome_obrigatorio' });
    if (!validEmail(input.email)) return send(res, 400, { error: 'email_invalido' });

    const cpf = digits(input.cpf, 11) || null;
    if (input.cpf && (!cpf || cpf.length !== 11)) return send(res, 400, { error: 'cpf_invalido' });

    const phoneCountryCode = nullable(input.phone_country_code) || '+55';
    if (!validPhone(input.phone, phoneCountryCode)) return send(res, 400, { error: 'telefone_invalido' });

    if (cpf) {
      const duplicate = await query(
        'SELECT id FROM members WHERE gym_id = $1 AND cpf = $2 AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1',
        [user.gym_id, cpf, input.member_id || null]
      );
      if (duplicate.rowCount) return send(res, 409, { error: 'cpf_ja_cadastrado' });
    }

    const values = {
      name: String(input.name).trim(),
      email: nullable(input.email)?.toLowerCase() || null,
      phone: digits(input.phone, 24) || null,
      phone_country_code: phoneCountryCode,
      birth_date: input.birth_date || null,
      document: nullable(input.document),
      cpf,
      rg: nullable(input.rg),
      address: nullable(input.address),
      postal_code: digits(input.postal_code, 8) || null,
      street: nullable(input.street),
      address_number: nullable(input.address_number),
      address_complement: nullable(input.address_complement),
      neighborhood: nullable(input.neighborhood),
      city: nullable(input.city),
      state: nullable(input.state),
      country: nullable(input.country) || 'Brasil',
      emergency_contact: nullable(input.emergency_contact),
      emergency_contact_name: nullable(input.emergency_contact_name),
      emergency_contact_phone: digits(input.emergency_contact_phone, 24) || null,
      allergies: nullable(rich.allergies),
      medical_notes: nullable(rich.medical_notes),
      nutrition_notes: nullable(rich.nutrition_notes),
      objective: nullable(rich.objective),
      notes: nullable(rich.notes),
      has_medical_pendency: Boolean(input.has_medical_pendency),
      has_medical_certificate: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate),
      medical_certificate_url: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) ? safeUploadLocation(input.medical_certificate_url) : null,
      medical_certificate_name: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) ? nullable(input.medical_certificate_name) : null,
      medical_certificate_mime: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) ? nullable(input.medical_certificate_mime) : null,
      medical_certificate_issued_at: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) && input.medical_certificate_issued_at ? String(input.medical_certificate_issued_at).slice(0, 10) : null,
      medical_certificate_expires_at: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) && input.medical_certificate_expires_at ? String(input.medical_certificate_expires_at).slice(0, 10) : null,
      medical_certificate_doctor: Boolean(input.has_medical_pendency) && Boolean(input.has_medical_certificate) ? nullable(input.medical_certificate_doctor) : null,
      medical_certificate_notes: Boolean(input.has_medical_pendency) ? nullable(rich.medical_certificate_notes) : null,
      enrollment_date: input.enrollment_date
        ? String(input.enrollment_date).slice(0, 10)
        : (input.starts_at ? String(input.starts_at).slice(0, 10) : new Date().toISOString().slice(0, 10)),
      due_day: (!isNaN(parseInt(input.due_day, 10)) && parseInt(input.due_day, 10) >= 1 && parseInt(input.due_day, 10) <= 31)
        ? parseInt(input.due_day, 10)
        : (parseInt(String(input.enrollment_date || '').slice(0, 10).split('-')[2], 10) || 13)
    };

    const params = [
      user.gym_id, values.name, values.email, values.phone, values.phone_country_code,
      values.birth_date, values.document, values.cpf, values.rg, values.address,
      values.postal_code, values.street, values.address_number, values.address_complement,
      values.neighborhood, values.city, values.state, values.country, values.emergency_contact,
      values.emergency_contact_name, values.emergency_contact_phone, values.allergies,
      values.medical_notes, values.nutrition_notes, values.objective, values.notes,
      values.enrollment_date, values.due_day,
      values.has_medical_pendency, values.has_medical_certificate, values.medical_certificate_url,
      values.medical_certificate_name, values.medical_certificate_mime, values.medical_certificate_issued_at,
      values.medical_certificate_expires_at, values.medical_certificate_doctor, values.medical_certificate_notes
    ];

    let result;
    if (input.member_id) {
      result = await query(
        `UPDATE members SET
          name=$3,email=$4,phone=$5,phone_country_code=$6,birth_date=$7,document=$8,cpf=$9,rg=$10,
          address=$11,postal_code=$12,street=$13,address_number=$14,address_complement=$15,
          neighborhood=$16,city=$17,state=$18,country=$19,emergency_contact=$20,
          emergency_contact_name=$21,emergency_contact_phone=$22,allergies=$23,medical_notes=$24,
          nutrition_notes=$25,objective=$26,notes=$27,enrollment_date=$28,due_day=$29,
          has_medical_pendency=$30,has_medical_certificate=$31,medical_certificate_url=$32,
          medical_certificate_name=$33,medical_certificate_mime=$34,medical_certificate_issued_at=$35,
          medical_certificate_expires_at=$36,medical_certificate_doctor=$37,medical_certificate_notes=$38,updated_at=now()
         WHERE id=$1 AND gym_id=$2
         RETURNING id,name,email,phone,status,cpf,rg,due_day,enrollment_date::text AS enrollment_date`,
        [input.member_id, ...params]
      );
    } else {
      result = await query(
        `INSERT INTO members (
          gym_id,name,email,phone,phone_country_code,birth_date,document,cpf,rg,address,
          postal_code,street,address_number,address_complement,neighborhood,city,state,country,
          emergency_contact,emergency_contact_name,emergency_contact_phone,allergies,medical_notes,
          nutrition_notes,objective,notes,enrollment_date,due_day,
          has_medical_pendency,has_medical_certificate,medical_certificate_url,
          medical_certificate_name,medical_certificate_mime,medical_certificate_issued_at,
          medical_certificate_expires_at,medical_certificate_doctor,medical_certificate_notes
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,
          $29,$30,$31,$32,$33,$34,$35,$36,$37
        ) RETURNING id,name,email,phone,status,cpf,rg,due_day,enrollment_date::text AS enrollment_date`,
        params
      );
    }

    if (!result.rowCount) return send(res, 404, { error: 'aluno_nao_encontrado' });

    // Se fornecido plano na matrícula/cadastro, cria ou atualiza vínculo e sincroniza faturas
    if (input.plan_id) {
      const planRes = await query(
        'SELECT id, name, price_cents, duration_days FROM plans WHERE id = $1 AND gym_id = $2 LIMIT 1',
        [input.plan_id, user.gym_id]
      );
      if (planRes.rowCount) {
        const planObj = planRes.rows[0];
        const durationDays = planObj.duration_days || 30;
        const memCurrent = await query(
          "SELECT id FROM memberships WHERE gym_id = $1 AND member_id = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1",
          [user.gym_id, result.rows[0].id]
        );
        let membershipId;
        if (memCurrent.rowCount) {
          membershipId = memCurrent.rows[0].id;
          await query(
            `UPDATE memberships
             SET plan_id = $3, starts_at = $4, due_day = $5,
                 ends_at = ($4::date + ($6 || ' days')::interval)::date,
                 updated_at = now()
             WHERE id = $1 AND gym_id = $2`,
            [membershipId, user.gym_id, input.plan_id, values.enrollment_date, values.due_day, durationDays]
          );
        } else {
          const newMem = await query(
            `INSERT INTO memberships (gym_id, member_id, plan_id, starts_at, ends_at, due_day, status)
             VALUES ($1, $2, $3, $4, ($4::date + ($5 || ' days')::interval)::date, $6, 'active')
             RETURNING id`,
            [user.gym_id, result.rows[0].id, input.plan_id, values.enrollment_date, durationDays, values.due_day]
          );
          membershipId = newMem.rows[0].id;
        }

        const { syncMembershipInvoices } = require('./studentInvoiceRoutes');
        await syncMembershipInvoices({
          query,
          gymId: user.gym_id,
          memberId: result.rows[0].id,
          activeMem: {
            id: membershipId,
            starts_at: values.enrollment_date,
            due_day: values.due_day,
            plan_name: planObj.name,
            price_cents: planObj.price_cents
          },
          dueDay: values.due_day,
          today: new Date()
        });
      }
    }
    const offline = await ensureOfflineCredential(query, user.gym_id, result.rows[0].id);
    let account = await query('SELECT id, email, is_active FROM member_accounts WHERE gym_id = $1 AND member_id = $2 LIMIT 1', [user.gym_id, result.rows[0].id]);
    let accountCreated = false;
    let accountError = null;
    let emailDelivery = null;
    if (!account.rowCount && values.email) {
      const emailConflict = await query('SELECT id FROM member_accounts WHERE lower(email) = lower($1) AND member_id <> $2 LIMIT 1', [values.email, result.rows[0].id]);
      if (emailConflict.rowCount) {
        accountError = 'email_ja_vinculado_a_outro_aluno';
      } else {
        account = await query(
          `INSERT INTO member_accounts (gym_id, member_id, email, secret_hash, is_active, must_change_password)
           VALUES ($1, $2, lower($3), $4, true, true)
           RETURNING id, email, is_active`,
          [user.gym_id, result.rows[0].id, values.email, hashPassword(ADMIN_DEFAULT_STUDENT_PASSWORD)]
        );
        accountCreated = true;
        const emailResult = await sendTransactionalEmail({
          to: values.email,
          subject: 'Seu acesso à Academia LOBO',
          text: `Olá, ${result.rows[0].name}!\n\nSeu acesso ao portal da Academia LOBO foi criado.\nE-mail: ${values.email}\nSenha inicial: ${ADMIN_DEFAULT_STUDENT_PASSWORD}\n\nNo primeiro acesso, você deverá criar uma nova senha pessoal.`,
          html: `<p>Olá, ${result.rows[0].name}!</p><p>Seu acesso ao portal da Academia LOBO foi criado.</p><p><strong>E-mail:</strong> ${values.email}<br><strong>Senha inicial:</strong> ${ADMIN_DEFAULT_STUDENT_PASSWORD}</p><p>No primeiro acesso, você deverá criar uma nova senha pessoal.</p>`
        });
        emailDelivery = emailResult.sent ? 'sent' : emailResult.reason || 'pending';
      }
    }
    await recordAudit(user, input.member_id ? 'update' : 'create', 'member', result.rows[0].id, { name: result.rows[0].name });
    return send(res, input.member_id ? 200 : 201, {
      ...result.rows[0],
      student_access: {
        account_created: accountCreated,
        account_email: account.rows[0]?.email || null,
        initial_password: accountCreated ? ADMIN_DEFAULT_STUDENT_PASSWORD : null,
        email_delivery: emailDelivery,
        pin: accountCreated ? offline.offline_pin : null,
        registration_number: offline.registration_number,
        error: accountError
      }
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/public/plans') {
    const result = await query(
      `SELECT id,name,price_cents,duration_days,description,benefits,rules
       FROM plans WHERE is_active=true AND price_cents>0
       ORDER BY price_cents ASC LIMIT 20`
    );
    return send(res, 200, { data: result.rows });
  }

  if (req.method === 'POST' && url.pathname === '/api/public/enrollments') {
    const input = await body(req);
    const email = String(input.email || '').trim().toLowerCase();
    const paymentMethod = String(input.payment_method || '').toLowerCase();
    if (!input.name || !input.plan_id || !email || !input.password) return send(res, 400, { error: 'dados_invalidos' });
    if (!validEmail(email)) return send(res, 400, { error: 'email_invalido' });
    if (!['pix', 'paypal'].includes(paymentMethod)) return send(res, 400, { error: 'metodo_pagamento_invalido' });
    const passwordCheck = validatePassword(input.password);
    if (!passwordCheck.valid) return send(res, 400, { error: passwordCheck.error });
    if (String(input.password) !== String(input.password_confirmation || '')) return send(res, 400, { error: 'senhas_nao_conferem' });
    const plan = await query('SELECT gym_id, name, price_cents, duration_days FROM plans WHERE id = $1 AND is_active = true AND price_cents > 0 LIMIT 1', [input.plan_id]);
    if (!plan.rowCount) return send(res, 404, { error: 'plano_nao_encontrado' });
    const existing = await query('SELECT id FROM member_accounts WHERE lower(email) = lower($1) LIMIT 1', [email]);
    if (existing.rowCount) return send(res, 409, { error: 'email_ja_cadastrado' });
    const pending = await query("SELECT id FROM public_enrollments WHERE lower(email) = lower($1) AND status IN ('pending_payment','pending') LIMIT 1", [email]);
    if (pending.rowCount) return send(res, 409, { error: 'matricula_em_andamento' });
    const enrollmentCode = code();
    const qrPayload = `ACADEMIA:${enrollmentCode}`;
    const result = await query(
      `INSERT INTO public_enrollments (
        gym_id, plan_id, name, email, phone, payment_method, enrollment_code, qr_payload,
        password_hash, status, payment_status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_payment','pending')
      RETURNING id, status, payment_status, enrollment_code, qr_payload`,
      [plan.rows[0].gym_id, input.plan_id, String(input.name).trim(), email, input.phone || null,
        paymentMethod, enrollmentCode, qrPayload, hashPassword(input.password)]
    );
    let checkout;
    try {
      checkout = paymentMethod === 'pix'
        ? await createPixPayment({ enrollmentId: result.rows[0].id, email, planName: plan.rows[0].name, amountCents: plan.rows[0].price_cents })
        : await createPaypalOrder({ enrollmentId: result.rows[0].id, planName: plan.rows[0].name, amountCents: plan.rows[0].price_cents });
    } catch (error) {
      await query("UPDATE public_enrollments SET status = 'cancelled', payment_status = 'failed' WHERE id = $1", [result.rows[0].id]);
      return send(res, error.statusCode || 503, { error: error.code || error.message || 'falha_no_pagamento', provider: error.provider });
    }
    const updated = await query(
      `UPDATE public_enrollments SET payment_provider=$2, provider_payment_id=$3,
        payment_status=$4, payment_checkout_url=$5, payment_qr_code=$6,
        payment_qr_code_base64=$7, payment_expires_at=$8
       WHERE id=$1
       RETURNING id, status, payment_status, enrollment_code, qr_payload`,
      [result.rows[0].id, checkout.provider, checkout.providerPaymentId, checkout.status, checkout.checkoutUrl || null,
        checkout.qrCode || null, checkout.qrCodeBase64 || null, checkout.expiresAt || null]
    );
    return send(res, 201, {
      ...updated.rows[0],
      payment_method: paymentMethod,
      payment: {
        provider: checkout.provider,
        payment_id: checkout.providerPaymentId,
        status: checkout.status,
        approval_url: checkout.checkoutUrl || null,
        qr_code: checkout.qrCode || null,
        qr_code_base64: checkout.qrCodeBase64 || null,
        expires_at: checkout.expiresAt || null
      }
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/public/enrollments/status') {
    const enrollmentId = url.searchParams.get('enrollment_id') || '';
    if (!enrollmentId) return send(res, 400, { error: 'id_obrigatorio' });
    const result = await query(
      `SELECT id, status, payment_method, payment_status, payment_provider,
              payment_checkout_url, payment_qr_code, payment_qr_code_base64,
              payment_expires_at, payment_confirmed_at, email_confirmation_sent_at,
              email_confirmed_at, confirmed_at
       FROM public_enrollments WHERE id = $1 LIMIT 1`,
      [enrollmentId]
    );
    if (!result.rowCount) return send(res, 404, { error: 'matricula_nao_encontrada' });
    let item = result.rows[0];
    if (item.payment_method === 'pix' && item.payment_provider === 'mercadopago' && item.payment_status !== 'paid' && item.provider_payment_id) {
      try {
        const providerPayment = await getMercadoPagoPayment(item.provider_payment_id);
        if (providerPayment.status === 'approved') {
          const confirmation = await confirmEnrollmentPayment({ enrollmentId: item.id, provider: 'mercadopago', providerPaymentId: providerPayment.id, providerStatus: providerPayment.status });
          item = { ...item, payment_status: 'paid', email_confirmation_sent_at: confirmation.emailDelivery === 'sent' ? new Date().toISOString() : null, payment_confirmed_at: new Date().toISOString() };
        }
      } catch (error) {
        if (error.code !== 'pagamento_nao_configurado') console.warn(`[payments] consulta Pix falhou: ${error.message}`);
      }
    }
    return send(res, 200, {
      id: item.id,
      status: item.status,
      payment_method: item.payment_method,
      payment_status: item.payment_status,
      payment_provider: item.payment_provider,
      payment: { checkout_url: item.payment_checkout_url, qr_code: item.payment_qr_code, qr_code_base64: item.payment_qr_code_base64, expires_at: item.payment_expires_at },
      email_delivery: item.email_confirmation_sent_at ? 'sent' : item.payment_status === 'paid' ? 'pending' : null,
      email_confirmed: Boolean(item.email_confirmed_at),
      confirmed: Boolean(item.confirmed_at)
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/public/payments/paypal/capture') {
    const input = await body(req);
    const orderId = String(input.order_id || '').trim();
    if (!input.enrollment_id || !/^[A-Za-z0-9_-]{5,100}$/.test(orderId)) return send(res, 400, { error: 'dados_invalidos' });
    const enrollment = await query(
      `SELECT id, payment_method, provider_payment_id, payment_status
       FROM public_enrollments WHERE id = $1 LIMIT 1`,
      [input.enrollment_id]
    );
    if (!enrollment.rowCount || enrollment.rows[0].payment_method !== 'paypal' || enrollment.rows[0].provider_payment_id !== orderId) return send(res, 404, { error: 'pagamento_nao_encontrado' });
    if (enrollment.rows[0].payment_status === 'paid') return send(res, 200, { status: 'paid', email_delivery: 'pending' });
    const capture = await capturePaypalOrder(orderId);
    if (capture.status !== 'COMPLETED') return send(res, 202, { status: capture.status || 'pending' });
    const confirmation = await confirmEnrollmentPayment({ enrollmentId: input.enrollment_id, provider: 'paypal', providerPaymentId: orderId, providerStatus: capture.status });
    return send(res, 200, { status: 'paid', email_delivery: confirmation.emailDelivery });
  }

  if (req.method === 'GET' && url.pathname === '/api/public/enrollments/confirm-email') {
    const token = url.searchParams.get('token') || '';
    if (!token) return send(res, 400, { error: 'token_invalido' });
    const result = await confirmEnrollmentEmail(token);
    return send(res, 200, { status: 'email_confirmado', enrollment: result });
  }

  return false;
}

module.exports = {
  handleMemberDetailRoutes,
  medicalAttachmentSignatureMatches,
  safeUploadLocation
};

