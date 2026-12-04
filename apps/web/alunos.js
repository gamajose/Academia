const host = window.location.hostname || 'localhost';
const API = localStorage.getItem('apiBaseUrl') || `http://${host}:3004`;
const TOKEN = localStorage.getItem('academiaToken') || '';
const $ = (id) => document.getElementById(id);
let rows = [];
let currentPage = 1;
let pageSize = 10;
let phoneWidget = null;
let credentialMemberId = '';
let credentialExpiresAt = null;
let credentialTimer = null;
let credentialRequestInFlight = false;
let credentialTtlSeconds = 30;
let activeStudentView = null;
let studentAiRefreshTimer = null;
let studentAiLoading = false;
let studentAiHistoryLoading = false;

async function req(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'erro_requisicao');
  return data;
}

const digits = (value) => String(value || '').replace(/\D/g, '');
const fieldValue = (id) => {
  const element = $(id);
  if (!element) return '';
  if (element.classList.contains('rich-editor') && window.AcademiaRichEditor) return window.AcademiaRichEditor.getValue(id);
  return element.isContentEditable ? element.innerHTML.trim() : element.value.trim();
};
const val = (id) => fieldValue(id);
const brl = (value) => (Number(value || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function formatCpf(value) {
  const number = digits(value).slice(0, 11);
  return number.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1-$2');
}

function formatPhone(value) {
  const number = digits(value).slice(0, 11);
  if (number.length <= 10) return number.replace(/^(\d{2})(\d{0,4})(\d{0,4})/, (_, ddd, a, b) => [ddd ? `(${ddd})` : '', a, b].filter(Boolean).join(' '));
  return number.replace(/^(\d{2})(\d)(\d{0,4})(\d{0,4})/, (_, ddd, nine, a, b) => `(${ddd}) ${nine} ${a}${b ? `-${b}` : ''}`.trim());
}

function formatCep(value) {
  return digits(value).slice(0, 8).replace(/^(\d{5})(\d)/, '$1-$2');
}

function formatDynamicCode(value) {
  const number = digits(value).slice(0, 6);
  return number.length === 6 ? `${number.slice(0, 3)} ${number.slice(3)}` : '--- ---';
}

function button(text, action, className = 'mini-button') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  element.onclick = action;
  return element;
}

function whatsappLink(phone) {
  const number = digits(phone);
  if (!number) return null;
  const international = (number.length <= 11 ? '55' : '') + number;
  const link = window.AcademiaIcons?.link('whatsapp', 'Abrir conversa no WhatsApp', 'contact-link whatsapp-contact') || document.createElement('a');
  link.href = 'https://wa.me/' + international;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function closeStudentCardMenus() {
  document.querySelectorAll('.mobile-card-menu-dropdown').forEach((menu) => menu.classList.add('hidden'));
  document.querySelectorAll('.mobile-card-menu-trigger').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  document.querySelectorAll('#students-list li').forEach((li) => li.style.removeProperty('z-index'));
}

async function deleteStudent(item) {
  if (!window.confirm(`Tem certeza que deseja excluir o aluno "${item.name || 'selecionado'}"?\nEsta ação excluirá o cadastro e todo o seu histórico.`)) {
    return;
  }
  $('students-status').textContent = 'Excluindo aluno...';
  try {
    await req('/api/members', {
      method: 'DELETE',
      body: JSON.stringify({ member_id: item.id })
    });
    $('students-status').textContent = 'Aluno excluído com sucesso.';
    await load();
  } catch (error) {
    $('students-status').textContent = `Não foi possível excluir: ${error.message}`;
  }
}

function studentCardMenu(item) {
  const wrap = document.createElement('div');
  wrap.className = 'mobile-card-menu student-card-menu';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'mobile-card-menu-trigger';
  trigger.textContent = '⋮';
  trigger.setAttribute('aria-label', `Opções de ${item.name}`);
  trigger.setAttribute('aria-expanded', 'false');
  const dropdown = document.createElement('div');
  dropdown.className = 'mobile-card-menu-dropdown hidden';

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.textContent = 'Editar aluno';
  edit.addEventListener('click', () => { closeStudentCardMenus(); openModal(item); });

  const status = document.createElement('button');
  status.type = 'button';
  status.className = item.status === 'active' ? 'danger' : '';
  status.textContent = item.status === 'active' ? 'Desativar aluno' : 'Ativar aluno';
  status.addEventListener('click', () => { closeStudentCardMenus(); void toggle(item); });

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'danger';
  remove.textContent = 'Excluir aluno';
  remove.addEventListener('click', () => { closeStudentCardMenus(); void deleteStudent(item); });

  dropdown.append(edit, status, remove);

  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    const opening = dropdown.classList.contains('hidden');
    closeStudentCardMenus();
    dropdown.classList.toggle('hidden', !opening);
    trigger.setAttribute('aria-expanded', String(opening));
    if (opening) {
      const parentLi = wrap.closest('li');
      if (parentLi) parentLi.style.setProperty('z-index', '1100', 'important');
    }
  });
  wrap.addEventListener('click', (event) => event.stopPropagation());
  wrap.addEventListener('keydown', (event) => event.stopPropagation());
  wrap.append(trigger, dropdown);
  return wrap;
}

document.addEventListener('click', closeStudentCardMenus);

function plainText(value) {
  const holder = document.createElement('div');
  holder.innerHTML = value || '';
  return holder.textContent?.trim() || 'Não informado';
}

function dateOnly(value) {
  if (!value || value === '-') return '-';
  const str = String(value).trim();
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  const d = new Date(str);
  if (!isNaN(d.getTime())) return d.toLocaleDateString('pt-BR');
  return str;
}

function assessmentAge(value) {
  if (!value) return 'Nunca avaliado';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return 'Data não informada';
  return `${Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000))} dias atrás`;
}

function setStudentViewTab(tabName = 'registration') {
  document.querySelectorAll('[data-student-view-tab]').forEach((button) => {
    const active = button.dataset.studentViewTab === tabName;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('[data-student-view-panel]').forEach((panel) => panel.classList.toggle('hidden', panel.dataset.studentViewPanel !== tabName));
  clearInterval(studentAiRefreshTimer);
  studentAiRefreshTimer = null;
  if (tabName === 'history' && activeStudentView) void loadStudentTrainingReviewHistory(activeStudentView.id);
  if (tabName === 'ai' && activeStudentView) {
    void loadStudentAi(activeStudentView.id);
    studentAiRefreshTimer = setInterval(() => {
      if (!document.hidden && !$('student-view-modal').classList.contains('hidden')) void loadStudentAi(activeStudentView?.id);
    }, 30000);
  }
}

function setStudentInfoTab(tabKey = 'objective') {
  document.querySelectorAll('[data-student-info-tab]').forEach((button) => {
    const active = button.dataset.studentInfoTab === tabKey;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.student-view-info-tab-panels > div').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `student-info-panel-${tabKey}`);
  });
}

function contextDecimal(id) {
  const raw = val(id).replace(',', '.');
  if (!raw) return null;
  const number = Number(raw);
  return Number.isFinite(number) ? number : null;
}

function setStudentContextModal(id, open) {
  const modal = $(id);
  if (!modal) return;
  modal.classList.toggle('hidden', !open);
  modal.setAttribute('aria-hidden', String(!open));
  document.body.classList.toggle('modal-open', open || !$('student-view-modal').classList.contains('hidden'));
}

function openStudentAssessmentModal() {
  if (!activeStudentView) return;
  $('student-assessment-form').reset();
  $('student-assessment-date').value = new Date().toISOString().slice(0, 10);
  $('student-assessment-member-name').textContent = activeStudentView.name || 'Aluno';
  $('student-assessment-status').textContent = '';
  setStudentContextModal('student-assessment-modal', true);
}

function openStudentGoalModal() {
  if (!activeStudentView) return;
  $('student-goal-form').reset();
  $('student-goal-member-name').textContent = activeStudentView.name || 'Aluno';
  $('student-goal-status').textContent = '';
  setStudentContextModal('student-goal-modal', true);
}

async function saveStudentAssessment(event) {
  event.preventDefault();
  if (!activeStudentView) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  try {
    button.disabled = true;
    $('student-assessment-status').textContent = 'Salvando...';
    await req('/api/assessments', { method: 'POST', body: JSON.stringify({
      member_id: activeStudentView.id,
      assessment_date: val('student-assessment-date') || null,
      weight_kg: contextDecimal('student-assessment-weight'), height_cm: contextDecimal('student-assessment-height'),
      body_fat_percent: contextDecimal('student-assessment-fat'), muscle_mass_kg: contextDecimal('student-assessment-muscle'),
      waist_cm: contextDecimal('student-assessment-waist'), chest_cm: contextDecimal('student-assessment-chest'),
      hip_cm: contextDecimal('student-assessment-hip'), biceps_cm: contextDecimal('student-assessment-biceps'),
      back_cm: contextDecimal('student-assessment-back'), notes: val('student-assessment-notes')
    }) });
    setStudentContextModal('student-assessment-modal', false);
    await openStudentView(activeStudentView);
    setStudentViewTab('ai');
  } catch (error) { $('student-assessment-status').textContent = `Não foi possível salvar: ${error.message}`; }
  finally { button.disabled = false; }
}

async function saveStudentGoal(event) {
  event.preventDefault();
  if (!activeStudentView) return;
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  try {
    button.disabled = true;
    $('student-goal-status').textContent = 'Salvando...';
    await req('/api/goals', { method: 'POST', body: JSON.stringify({ member_id: activeStudentView.id, goal_type: val('student-goal-type'), target_value: contextDecimal('student-goal-value'), target_date: val('student-goal-date') || null, notes: val('student-goal-notes') }) });
    setStudentContextModal('student-goal-modal', false);
    await openStudentView(activeStudentView);
    setStudentViewTab('goals');
  } catch (error) { $('student-goal-status').textContent = `Não foi possível salvar: ${error.message}`; }
  finally { button.disabled = false; }
}

async function openStudentSummary() {
  if (!activeStudentView) return;
  $('student-summary-member-name').textContent = activeStudentView.name || 'Aluno';
  $('student-summary-status').textContent = 'Carregando resumo...';
  $('student-summary-list').replaceChildren();
  setStudentContextModal('student-summary-modal', true);
  try {
    const result = await req(`/api/assessments/summary?member_id=${encodeURIComponent(activeStudentView.id)}`);
    if (!result.current) { $('student-summary-status').textContent = 'Nenhuma avaliação encontrada para este aluno.'; return; }
    $('student-summary-status').textContent = '';
    const number = (value, suffix = '') => value === null || value === undefined || value === '' ? '-' : `${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}${suffix}`;
    const items = [`Avaliação atual: ${dateOnly(result.current.assessment_date)}`, `Peso atual: ${number(result.current.weight_kg, ' kg')}`, `Gordura atual: ${number(result.current.body_fat_percent, '%')}`, `Massa muscular: ${number(result.current.muscle_mass_kg, ' kg')}`, `Variação de peso: ${number(result.delta?.weight_kg, ' kg')}`, `Variação de gordura: ${number(result.delta?.body_fat_percent, '%')}`, `Variação de cintura: ${number(result.delta?.waist_cm, ' cm')}`, `Análise inteligente: ${result.analysis?.message || 'Registre uma segunda medição para comparar.'}`];
    for (const text of items) { const row = document.createElement('li'); row.textContent = text; $('student-summary-list').appendChild(row); }
  } catch (error) { $('student-summary-status').textContent = `Não foi possível carregar: ${error.message}`; }
}

function renderStudentAi(result, host = $('student-view-ai-content')) {
  host.replaceChildren();
  const analysis = result.recent_analysis || result.analysis;
  const currentAssessment = result.assessments?.[0] || result.baseline || {};

  const facts = document.createElement('div'); facts.className = 'student-admin-ai-facts';
  const factItems = [
    ['Avaliações', result.assessment_count ?? result.assessments?.length ?? 0],
    ['Treinos no período', result.training_sessions || 0],
    ['Metas ativas', result.active_goal_count ?? (result.goals || []).filter((goal) => !['completed', 'closed'].includes(goal.status)).length]
  ];
  for (const [label, value] of factItems) { const card = document.createElement('div'); const name = document.createElement('span'); name.textContent = label; const content = document.createElement('strong'); content.textContent = String(value); card.append(name, content); facts.appendChild(card); }
  host.appendChild(facts);

  const metrics = analysis?.metrics || {};
  const metricDefinitions = [['weight_kg', 'Peso', ' kg'], ['body_fat_percent', 'Gordura corporal', '%'], ['muscle_mass_kg', 'Massa muscular', ' kg'], ['waist_cm', 'Cintura', ' cm']];
  if (Object.keys(metrics).length) {
    const grid = document.createElement('div'); grid.className = 'student-admin-ai-metrics';
    for (const [field, label, suffix] of metricDefinitions) {
      const metric = metrics[field] || {}; const card = document.createElement('article'); card.className = metric.source === 'estimated' ? 'is-estimated' : '';
      const heading = document.createElement('div'); const name = document.createElement('span'); name.textContent = label; const source = document.createElement('small'); source.textContent = metric.source === 'estimated' ? 'Estimado' : 'Medido'; heading.append(name, source);
      const value = document.createElement('strong'); value.textContent = metric.value === null || metric.value === undefined ? '-' : `${Number(metric.value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}${suffix}`;
      const delta = document.createElement('b');
      if (metric.delta === null || metric.delta === undefined) delta.textContent = 'Sem comparação';
      else { delta.className = metric.delta > 0 ? 'is-up' : metric.delta < 0 ? 'is-down' : 'is-stable'; delta.textContent = `${metric.delta > 0 ? '↑' : metric.delta < 0 ? '↓' : '→'} ${Math.abs(Number(metric.delta)).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}${field === 'body_fat_percent' ? ' p.p.' : suffix}`; }
      card.append(heading, value, delta); grid.appendChild(card);
    }
    host.appendChild(grid);
  }

  const metricNumber = (key) => {
    const raw = metrics[key]?.value ?? currentAssessment[key];
    if (raw === null || raw === undefined || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const weight = metricNumber('weight_kg');
  const heightCm = metricNumber('height_cm');
  const fatPercent = metricNumber('body_fat_percent');
  const waist = metricNumber('waist_cm');
  const heightM = heightCm ? heightCm / 100 : null;
  const technicalItems = [
    ['IMC', weight !== null && heightM ? weight / (heightM * heightM) : null, 'kg/m²', metrics.weight_kg?.source === 'estimated' || metrics.height_cm?.source === 'estimated'],
    ['Relação cintura/altura', waist !== null && heightCm ? waist / heightCm : null, '', metrics.waist_cm?.source === 'estimated' || metrics.height_cm?.source === 'estimated'],
    ['Massa de gordura', weight !== null && fatPercent !== null ? weight * fatPercent / 100 : null, ' kg', metrics.weight_kg?.source === 'estimated' || metrics.body_fat_percent?.source === 'estimated'],
    ['Massa livre de gordura', weight !== null && fatPercent !== null ? weight * (1 - fatPercent / 100) : null, ' kg', metrics.weight_kg?.source === 'estimated' || metrics.body_fat_percent?.source === 'estimated']
  ];
  if (technicalItems.some(([, value]) => value !== null)) {
    const section = document.createElement('section'); section.className = 'student-ai-technical';
    const title = document.createElement('h4'); title.textContent = 'Indicadores técnicos'; section.appendChild(title);
    const grid = document.createElement('div'); grid.className = 'student-ai-technical-grid';
    for (const [label, rawValue, suffix, estimated] of technicalItems) {
      const card = document.createElement('article'); if (estimated) card.classList.add('is-estimated');
      const name = document.createElement('span'); name.textContent = label;
      const value = document.createElement('strong'); value.textContent = rawValue === null ? '-' : `${Number(rawValue).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}${suffix}`;
      const source = document.createElement('small'); source.textContent = rawValue === null ? 'Sem dados' : estimated ? 'Calculado com estimativa' : 'Calculado com medições';
      card.append(name, value, source); grid.appendChild(card);
    }
    section.appendChild(grid); host.appendChild(section);
  }
}

function trainingReviewConfidencePercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, Math.round(number <= 1 ? number * 100 : number)));
}

function trainingReviewText(value) {
  return String(value || '')
    .replace(/\bfat_loss\b/gi, 'redução de gordura')
    .replace(/\bmuscle_gain\b/gi, 'ganho de massa muscular')
    .replace(/\bprofessional_review\b/gi, 'revisão do professor')
    .replace(/\breplace_partially\b/gi, 'substituição parcial')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trainingReviewRecommendation(review) {
  if (review?.requires_human_review || review?.status === 'professional_review') return 'Solicite revisão do professor.';
  const labels = {
    maintain: 'Mantenha a ficha atual.',
    adjust: 'Ajuste a ficha com acompanhamento.',
    replace_partially: 'Revise parte da ficha.'
  };
  return labels[review?.status] || 'Acompanhe a ficha com o professor.';
}

function trainingReviewDecision(review) {
  if (review?.approved_at) return 'Aprovada pelo professor';
  if (review?.rejected_at) return 'Rejeitada pelo professor';
  return 'Aguardando decisão do professor';
}

function trainingReviewSource(review) {
  return review?.source === 'rules_fallback' ? 'Regras automáticas' : 'IA da ficha de treino';
}

function appendTrainingReviewItems(documentTarget, parent, titleText, items) {
  const cleanItems = (Array.isArray(items) ? items : []).filter(Boolean);
  if (!cleanItems.length) return;
  const section = documentTarget.createElement('section');
  section.className = 'student-training-review-section';
  const title = documentTarget.createElement('h5');
  title.textContent = titleText;
  const list = documentTarget.createElement('div');
  list.className = 'student-training-review-items';
  cleanItems.forEach((item) => {
    const card = documentTarget.createElement('article');
    const heading = documentTarget.createElement('strong');
    const copy = documentTarget.createElement('p');
    if (typeof item === 'string') {
      heading.textContent = trainingReviewText(item);
    } else {
      heading.textContent = trainingReviewText(item.suggested_action || item.description || item.type || 'Registro');
      copy.textContent = trainingReviewText(item.reason || (Array.isArray(item.evidence) ? item.evidence.join(' · ') : ''));
    }
    card.appendChild(heading);
    if (copy.textContent) card.appendChild(copy);
    list.appendChild(card);
  });
  section.append(title, list);
  parent.appendChild(section);
}

function studentTrainingReviewHistoryEntry(review) {
  const details = document.createElement('details');
  details.className = 'student-ai-history-entry student-training-review-entry';
  const summary = document.createElement('summary');
  const copy = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = review.plan_name ? `Ficha: ${review.plan_name}` : 'Análise da ficha de treino';
  const meta = document.createElement('span');
  const date = review.created_at ? new Date(review.created_at).toLocaleString('pt-BR') : 'Data não informada';
  meta.textContent = `${date} · ${trainingReviewConfidencePercent(review.confidence)}% de confiabilidade · ${trainingReviewSource(review)}`;
  copy.append(title, meta);
  const indicator = document.createElement('span');
  indicator.className = 'student-ai-history-toggle';
  indicator.textContent = 'Ver análise';
  summary.append(copy, indicator);

  const body = document.createElement('div');
  body.className = 'student-ai-history-body student-training-review-body';
  const overview = document.createElement('div');
  overview.className = 'student-training-review-overview';
  [
    ['Recomendação', trainingReviewRecommendation(review)],
    ['Confiabilidade', `${trainingReviewConfidencePercent(review.confidence)}%`],
    ['Situação', trainingReviewDecision(review)]
  ].forEach(([label, value]) => {
    const card = document.createElement('article');
    const name = document.createElement('span'); name.textContent = label;
    const content = document.createElement('strong'); content.textContent = value;
    card.append(name, content); overview.appendChild(card);
  });
  body.appendChild(overview);

  const summaryText = trainingReviewText(review.summary);
  if (summaryText) {
    const summaryCard = document.createElement('p');
    summaryCard.className = 'student-training-review-summary';
    summaryCard.textContent = summaryText;
    body.appendChild(summaryCard);
  }
  appendTrainingReviewItems(document, body, 'Pontos identificados', review.signals);
  appendTrainingReviewItems(document, body, 'Próximos passos', review.suggestions);

  const messages = [];
  if (review.student_message) messages.push({ description: 'Mensagem para o aluno', evidence: [review.student_message] });
  if (review.trainer_notes) messages.push({ description: 'Observação profissional', evidence: [review.trainer_notes] });
  if (review.rejection_reason) messages.push({ description: 'Motivo da rejeição', evidence: [review.rejection_reason] });
  appendTrainingReviewItems(document, body, 'Mensagens registradas', messages);

  details.append(summary, body);
  details.addEventListener('toggle', () => {
    indicator.textContent = details.open ? 'Ocultar análise' : 'Ver análise';
    if (!details.open) return;
    details.parentElement?.querySelectorAll('details[open]').forEach((item) => {
      if (item !== details) item.removeAttribute('open');
    });
  });
  return details;
}

const studentHistoryPageSize = 5;
const studentHistoryCache = new Map();
const studentHistoryOffset = new Map();

function renderStudentTrainingReviewHistory(rows, target, { memberId = activeStudentView?.id, append = false } = {}) {
  if (!target) return;
  const targetId = target.id || 'student-history-target';

  if (memberId && Array.isArray(rows) && rows.length) {
    studentHistoryCache.set(String(memberId), rows);
  }

  const allRecords = rows && rows.length ? rows : (studentHistoryCache.get(String(memberId)) || []);

  if (!append) {
    target.replaceChildren();
    studentHistoryOffset.set(targetId, 0);
  }

  if (!allRecords.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Nenhuma análise gerada na aba Treinos para este aluno.';
    target.appendChild(empty);
    return;
  }

  const existingLoader = target.querySelector('.student-history-feed-loader');
  if (existingLoader) existingLoader.remove();

  const currentOffset = studentHistoryOffset.get(targetId) || 0;
  const nextSlice = allRecords.slice(currentOffset, currentOffset + studentHistoryPageSize);

  for (const review of nextSlice) {
    target.appendChild(studentTrainingReviewHistoryEntry(review));
  }

  const newOffset = currentOffset + nextSlice.length;
  studentHistoryOffset.set(targetId, newOffset);

  if (newOffset < allRecords.length) {
    const loaderWrap = document.createElement('div');
    loaderWrap.className = 'student-history-feed-loader';
    loaderWrap.style.cssText = 'text-align: center; padding: 14px 0; margin-top: 8px;';

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'button secondary';
    moreBtn.style.cssText = 'width: auto; margin: 0 auto; padding: 8px 18px; font-size: 13px; font-weight: 700;';
    moreBtn.textContent = `Carregar mais análises (${newOffset} de ${allRecords.length})`;
    moreBtn.addEventListener('click', (event) => {
      event.preventDefault();
      renderStudentTrainingReviewHistory(allRecords, target, { memberId, append: true });
    });

    loaderWrap.appendChild(moreBtn);
    target.appendChild(loaderWrap);

    const scrollParent = target.closest('.modal-card') || window;
    const checkScroll = () => {
      if (!loaderWrap.isConnected) {
        scrollParent.removeEventListener('scroll', checkScroll);
        return;
      }
      const rect = loaderWrap.getBoundingClientRect();
      const parentBottom = scrollParent === window ? window.innerHeight : scrollParent.getBoundingClientRect().bottom;
      if (rect.top <= parentBottom + 120) {
        scrollParent.removeEventListener('scroll', checkScroll);
        renderStudentTrainingReviewHistory(allRecords, target, { memberId, append: true });
      }
    };
    scrollParent.addEventListener('scroll', checkScroll, { passive: true });
  }
}

async function loadStudentTrainingReviewHistory(memberId = activeStudentView?.id) {
  if (!memberId || studentAiHistoryLoading) return;
  studentAiHistoryLoading = true;
  const profileStatus = $('student-view-ai-history-status');
  const modalStatus = $('student-ai-history-modal-status');
  if (profileStatus) profileStatus.textContent = 'Carregando análises da ficha...';
  if (modalStatus && !$('student-ai-history-modal').classList.contains('hidden')) modalStatus.textContent = 'Carregando análises da ficha...';
  try {
    const cached = studentHistoryCache.get(String(memberId));
    if (cached && cached.length) {
      renderStudentTrainingReviewHistory(cached, $('student-view-ai-history-list'), { memberId });
      renderStudentTrainingReviewHistory(cached, $('student-ai-history-modal-list'), { memberId });
    }
    const result = await req(`/api/training/plans/reviews/member?member_id=${encodeURIComponent(memberId)}&limit=50`);
    if (String(activeStudentView?.id || '') !== String(memberId)) return;
    const records = Array.isArray(result.data) ? result.data : [];
    renderStudentTrainingReviewHistory(records, $('student-view-ai-history-list'), { memberId });
    renderStudentTrainingReviewHistory(records, $('student-ai-history-modal-list'), { memberId });
    if (profileStatus) profileStatus.textContent = '';
    if (modalStatus) modalStatus.textContent = '';
  } catch (error) {
    const message = `Não foi possível carregar as análises da ficha: ${error.message}`;
    if (profileStatus) profileStatus.textContent = message;
    if (modalStatus) modalStatus.textContent = message;
  } finally {
    studentAiHistoryLoading = false;
  }
}

function openStudentAiHistoryModal() {
  if (!activeStudentView) return;
  $('student-ai-history-member-name').textContent = activeStudentView.name || 'Aluno';
  setStudentContextModal('student-ai-history-modal', true);
  void loadStudentTrainingReviewHistory(activeStudentView.id);
}

async function loadStudentAi(memberId = activeStudentView?.id) {
  if (!memberId || studentAiLoading) return;
  studentAiLoading = true;
  const requestedMemberId = String(memberId);
  $('student-view-ai-status').textContent = 'Analisando rendimento...';
  try {
    const result = await req(`/api/assessments/analysis?member_id=${encodeURIComponent(memberId)}`);
    if (String(activeStudentView?.id || '') !== requestedMemberId) return;
    $('student-view-ai-status').textContent = '';
    renderStudentAi(result);
  } catch (error) {
    if (String(activeStudentView?.id || '') !== requestedMemberId) return;
    $('student-view-ai-status').textContent = `Não foi possível gerar a análise: ${error.message}`;
    $('student-view-ai-content').replaceChildren();
  } finally { studentAiLoading = false; }
}

function openStudentViewModal() {
  $('student-view-modal').classList.remove('hidden');
  $('student-view-modal').setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

function closeStudentViewModal() {
  clearInterval(studentAiRefreshTimer);
  studentAiRefreshTimer = null;
  $('student-view-modal').classList.add('hidden');
  $('student-view-modal').setAttribute('aria-hidden', 'true');
  if ($('student-form-panel').classList.contains('hidden') && $('credential-preview-modal').classList.contains('hidden')) document.body.classList.remove('modal-open');
}

async function openStudentView(item) {
  activeStudentView = item;
  setStudentViewTab('registration');
  setStudentInfoTab('objective');
  $('student-view-name').textContent = item.name || 'Aluno';
  if ($('student-view-email')) $('student-view-email').textContent = item.email ? ` · ${item.email}` : '';
  if ($('student-view-phone')) $('student-view-phone').textContent = item.phone ? formatPhone(item.phone) : '';
  if ($('student-view-contact')) $('student-view-contact').textContent = [item.email, item.phone ? formatPhone(item.phone) : ''].filter(Boolean).join(' · ') || 'Sem contato informado';
  const isActive = item.status === 'active';
  const statusDot = $('student-view-status-dot');
  if (statusDot) {
    statusDot.className = `status-toggle-dot ${isActive ? 'is-active' : 'is-inactive'}`;
    statusDot.title = isActive ? 'Aluno ativo (clique para desativar)' : 'Aluno inativo (clique para ativar)';
    statusDot.onclick = async (event) => {
      event.stopPropagation();
      await toggle(item);
      item.status = item.status === 'active' ? 'inactive' : 'active';
      void openStudentView(item);
    };
  }
  $('student-view-status').textContent = isActive ? 'Ativo' : 'Inativo';
  $('student-view-plan').textContent = item.plan_name || 'Sem plano ativo';
  $('student-view-training').textContent = item.training_plan_name ? `${item.training_plan_name} · ${item.training_exercise_count || 0} exercício(s) · ${item.training_plan_age_days || 0} dias` : 'Sem ficha ativa';
  $('student-view-assessment-age').textContent = item.latest_assessment_date ? `${dateOnly(item.latest_assessment_date)} · ${assessmentAge(item.latest_assessment_date)}` : 'Nunca avaliado';
  $('student-view-objective').textContent = plainText(item.objective);
  $('student-view-allergies').textContent = plainText(item.allergies);
  $('student-view-medical').textContent = plainText(item.medical_notes);
  $('student-view-notes').textContent = plainText(item.notes);
  renderStudentViewAttachments(item);
  const photo = $('student-view-photo');
  photo.hidden = !item.photo_url;
  photo.src = item.photo_url || '';
  $('student-view-photo-empty').hidden = Boolean(item.photo_url);
  $('student-view-exercises').innerHTML = '<li class="empty-state">Carregando ficha...</li>';
  $('student-view-ai-history-list').innerHTML = '<div class="empty-state">Carregando análises da ficha...</div>';
  $('student-view-goal-list').innerHTML = '<li class="empty-state">Carregando metas...</li>';
  $('student-view-media').innerHTML = '<div class="empty-state">Carregando fotos...</div>';
  $('student-view-ai-content').replaceChildren();
  $('student-view-ai-status').textContent = 'Analisando rendimento...';
  openStudentViewModal();
  void loadStudentAi(item.id);
  try {
    const [assessmentResult, goalResult, trainingResult] = await Promise.all([
      req(`/api/assessments?member_id=${encodeURIComponent(item.id)}`),
      req(`/api/goals?member_id=${encodeURIComponent(item.id)}`),
      item.training_plan_id ? req(`/api/training/plans/detail?plan_id=${encodeURIComponent(item.training_plan_id)}`) : Promise.resolve({ exercises: [] })
    ]);
    const exerciseList = $('student-view-exercises');
    exerciseList.innerHTML = '';
    for (const exercise of trainingResult.exercises || []) {
      const row = document.createElement('li');
      row.className = 'student-view-assessment-row';
      const name = document.createElement('strong'); name.textContent = exercise.exercise_name || 'Exercício';
      const details = document.createElement('span'); details.textContent = `${exercise.day_title || 'Treino'} · ${exercise.sets || '-'} séries · ${exercise.reps || '-'} repetições`;
      row.append(name, details); exerciseList.appendChild(row);
    }
    if (!exerciseList.children.length) exerciseList.innerHTML = '<li class="empty-state">Nenhum exercício em ficha ativa.</li>';
    const assessments = assessmentResult.data || [];
    const latestAssessment = assessments[0];
    $('student-view-assessment-age').textContent = latestAssessment?.assessment_date ? `${dateOnly(latestAssessment.assessment_date)} · ${assessmentAge(latestAssessment.assessment_date)}` : 'Nunca avaliado';
    const media = new Map();
    if (item.photo_url) media.set(item.photo_url, { url: item.photo_url, label: 'Foto do perfil' });
    for (const assessment of assessments) {
      if (assessment.photo_url) media.set(assessment.photo_url, { url: assessment.photo_url, label: `Avaliação de ${dateOnly(assessment.assessment_date)}` });
    }
    const mediaGrid = $('student-view-media');
    mediaGrid.innerHTML = '';
    for (const mediaItem of media.values()) {
      const figure = document.createElement('figure');
      const image = document.createElement('img'); image.src = mediaItem.url; image.alt = mediaItem.label; image.loading = 'lazy';
      const caption = document.createElement('figcaption'); caption.textContent = mediaItem.label;
      figure.append(image, caption); mediaGrid.appendChild(figure);
    }
    if (!mediaGrid.children.length) mediaGrid.innerHTML = '<div class="empty-state">Nenhuma foto vinculada a este aluno.</div>';
    const goals = goalResult.data || [];
    $('student-view-goals').textContent = goals.length ? goals.map((goal) => `${goal.goal_type}: ${goal.target_value ?? '-'}${goal.target_date ? ` até ${new Date(`${String(goal.target_date).slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR')}` : ''}`).join(' · ') : 'Nenhuma meta cadastrada.';
    const goalList = $('student-view-goal-list'); goalList.innerHTML = '';
    for (const goal of goals) {
      const row = document.createElement('li'); row.className = 'student-view-assessment-row';
      const copy = document.createElement('div'); const title = document.createElement('strong'); title.textContent = goal.goal_type || 'Meta';
      const detail = document.createElement('span'); detail.textContent = `Alvo: ${goal.target_value ?? '-'} · Data: ${dateOnly(goal.target_date)} · Status: ${goal.status || 'active'}`;
      copy.append(title, detail); row.appendChild(copy); goalList.appendChild(row);
    }
    if (!goalList.children.length) goalList.innerHTML = '<li class="empty-state">Nenhuma meta cadastrada.</li>';
  } catch (error) {
    $('student-view-ai-history-status').textContent = `Não foi possível carregar o histórico: ${error.message}`;
    $('student-view-media').innerHTML = `<div class="empty-state">Não foi possível carregar as fotos.</div>`;
    $('student-view-goal-list').innerHTML = `<li class="empty-state">Não foi possível carregar as metas.</li>`;
  }
}

function render() {
  const list = $('students-list');
  const term = normalizeStudentSearch(val('student-search'));
  const searchField = val('student-search-field') || 'all';
  const statusFilter = val('student-status-filter') || 'all';
  const paymentFilter = val('student-payment-filter') || 'all';
  const trainingFilter = val('student-training-filter') || 'all';
  list.innerHTML = '';
  const filtered = rows.filter((item) => {
    if (term) {
      const searchable = {
        name: item.name || '',
        email: item.email || '',
        phone: item.phone || '',
        all: `${item.name || ''} ${item.email || ''} ${item.phone || ''} ${item.cpf || ''} ${item.rg || ''}`
      };
      const source = searchable[searchField] ?? searchable.all;
      const textMatch = normalizeStudentSearch(source).includes(term);
      const digitTerm = digits(term);
      const digitMatch = digitTerm && digits(source).includes(digitTerm);
      if (!textMatch && !digitMatch) return false;
    }
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    const hasOverduePayment = Number(item.overdue_amount_cents || 0) > 0;
    if (paymentFilter === 'current' && hasOverduePayment) return false;
    if (paymentFilter === 'overdue' && !hasOverduePayment) return false;
    const hasTrainingPlan = Boolean(item.training_plan_id);
    if (trainingFilter === 'with' && !hasTrainingPlan) return false;
    if (trainingFilter === 'without' && hasTrainingPlan) return false;
    return true;
  });
  syncStudentFilterState(filtered.length);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  currentPage = Math.min(currentPage, totalPages);
  const start = (currentPage - 1) * pageSize;
  const visibleRows = filtered.slice(start, start + pageSize);

  for (const item of visibleRows) {
    const pending = Number(item.pending_amount_cents || 0);
    const overdue = Number(item.overdue_amount_cents || 0);
    const li = document.createElement('li');
    li.className = 'entity-card';
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.setAttribute('aria-label', `Visualizar cadastro de ${item.name}`);
    li.addEventListener('click', () => openStudentView(item));
    li.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openStudentView(item); } });
    const main = document.createElement('div');
    main.className = 'entity-main';
    const hasWarning = overdue > 0 || pending > 0;
    const warningTitle = overdue > 0 ? `Em atraso: ${brl(overdue)}` : `Pendente: ${brl(pending)}`;
    main.innerHTML = `
      <div class="entity-title-row">
        <button type="button" class="status-toggle-dot ${item.status === 'active' ? 'is-active' : 'is-inactive'}" title="${item.status === 'active' ? 'Aluno ativo (clique para desativar)' : 'Aluno inativo (clique para ativar)'}" aria-label="${item.status === 'active' ? 'Desativar aluno' : 'Ativar aluno'}"></button>
        ${hasWarning ? `<span class="student-warning-triangle" title="${warningTitle}" aria-label="${warningTitle}"><svg viewBox="0 0 24 24" width="16" height="16" fill="#f59e0b" stroke="#b45309" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13" stroke="#fff" stroke-width="2"/><circle cx="12" cy="17" r="1" fill="#fff" stroke="none"/></svg></span>` : ''}
        <strong>${item.name}</strong>
      </div>
      <span class="student-card-email">${item.email || 'Sem e-mail'}</span>
      <span class="student-card-phone">${item.phone ? formatPhone(item.phone) : 'Sem telefone'}</span>
      <span class="student-card-tags">${overdue > 0 ? `<span class="badge bad">Em atraso ${brl(overdue)}</span>` : ''}${item.has_medical_pendency ? `<span class="badge ${item.has_medical_certificate && item.medical_certificate_url ? 'ok' : 'warn'}">${item.has_medical_certificate && item.medical_certificate_url ? 'Atestado anexado' : 'Pendência médica'}</span>` : ''}<span class="student-info-chip ${item.training_plan_id ? 'has-content' : 'empty-content'}">${item.training_plan_id ? `Ficha ativa · ${item.training_exercise_count || 0} exercício(s)` : 'Sem ficha ativa'}</span><span class="student-info-chip ${item.latest_assessment_date ? 'has-history' : 'empty-content'}">${item.latest_assessment_date ? `Histórico desde ${dateOnly(item.latest_assessment_date)}` : 'Sem histórico de avaliação'}</span></span>`;

    const statusDot = main.querySelector('.status-toggle-dot');
    statusDot?.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggle(item);
    });
    const whatsapp = whatsappLink(item.phone);
    const actions = document.createElement('div');
    actions.className = 'entity-actions student-card-actions';
    const actionStack = document.createElement('div');
    actionStack.className = 'student-action-stack';
    if (whatsapp) {
      whatsapp.className = (whatsapp.className ? whatsapp.className + ' ' : '') + 'student-btn-whatsapp';
      whatsapp.addEventListener('click', (event) => event.stopPropagation());
      actionStack.appendChild(whatsapp);
    }
    if (window.AcademiaModules?.isEnabled?.('access') !== false) {
      const credentialButton = window.AcademiaIcons.button('qr', 'Abrir QR Code e credencial');
      credentialButton.className = (credentialButton.className ? credentialButton.className + ' ' : '') + 'student-btn-qr';
      credentialButton.dataset.moduleFeature = 'access';
      credentialButton.addEventListener('click', (event) => {
        event.stopPropagation();
        openCredentialPreview(item);
      });
      actionStack.appendChild(credentialButton);
    }
    if (actionStack.children.length > 0) {
      actions.appendChild(actionStack);
    }
    actions.appendChild(studentCardMenu(item));
    li.append(main, actions);
    list.appendChild(li);
  }

  if (!list.children.length) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    li.textContent = 'Nenhum aluno encontrado.';
    list.appendChild(li);
  }
  const countEl = $('student-count');
  if (countEl) countEl.textContent = '';
  renderPagination(filtered.length, totalPages);
}

function normalizeStudentSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

function syncStudentFilterState(filteredCount) {
  const activeCount = [
    val('student-search'),
    val('student-status-filter') !== 'all' ? val('student-status-filter') : '',
    val('student-payment-filter') !== 'all' ? val('student-payment-filter') : '',
    val('student-training-filter') !== 'all' ? val('student-training-filter') : ''
  ].filter(Boolean).length;
  const toggle = $('student-search-toggle');
  toggle.classList.toggle('has-active-filters', activeCount > 0);
  toggle.setAttribute('aria-label', activeCount ? `Pesquisar e filtrar alunos, ${activeCount} filtro(s) ativo(s)` : 'Pesquisar e filtrar alunos');
  const summary = $('student-active-filters');
  summary.textContent = activeCount ? `${activeCount} filtro(s) ativo(s) · ${filteredCount} resultado(s)` : '';
  summary.classList.toggle('hidden', activeCount === 0);
}

function renderPagination(totalItems, totalPages) {
  const pagination = $('student-pagination');
  pagination.innerHTML = '';
  if (!totalItems) return;
  const pageSizeField = document.createElement('label');
  pageSizeField.className = 'student-page-size';
  pageSizeField.innerHTML = '<span>Por página</span><select aria-label="Alunos por página"><option value="10">10</option><option value="25">25</option><option value="50">50</option><option value="100">100</option></select>';
  const select = pageSizeField.querySelector('select');
  select.value = String(pageSize);
  select.addEventListener('change', () => { pageSize = Number(select.value) || 10; currentPage = 1; render(); });
  pagination.appendChild(pageSizeField);
  if (totalPages <= 1) return;
  const pages = document.createElement('div');
  pages.className = 'student-page-buttons';
  for (let page = 1; page <= totalPages; page += 1) {
    const pageButton = document.createElement('button');
    pageButton.type = 'button';
    pageButton.className = `mini-button ${page === currentPage ? 'current' : 'secondary'}`;
    pageButton.textContent = String(page);
    pageButton.setAttribute('aria-label', `Página ${page}`);
    pageButton.setAttribute('aria-current', page === currentPage ? 'page' : 'false');
    pageButton.addEventListener('click', () => { currentPage = page; render(); });
    pages.appendChild(pageButton);
  }
  pagination.appendChild(pages);
}

async function load() {
  if (!TOKEN) { location.href = './student-login.html'; return; }
  try {
    const result = await req('/api/members/detail');
    rows = result.data || [];
    currentPage = 1;
    render();
    $('students-status').textContent = '';
  } catch (error) {
    $('students-status').textContent = `Erro: ${error.message}`;
  }
}

function setValue(id, value) {
  const element = $(id);
  if (!element) return;
  if (element.classList.contains('rich-editor') && window.AcademiaRichEditor) {
    window.AcademiaRichEditor.setValue(id, value);
    return;
  }
  if (element.isContentEditable) element.innerHTML = value || '';
  else element.value = value ?? '';
}

function initPhoneWidget() {
  if (!window.intlTelInput || !$('student-phone')) return;
  phoneWidget = window.intlTelInput($('student-phone'), {
    initialCountry: 'br',
    preferredCountries: ['br', 'pt', 'us'],
    separateDialCode: true,
    nationalMode: true,
    showSelectedDialCode: true,
    countrySearch: true,
    useFullscreenPopup: true,
    i18n: { searchPlaceholder: 'Buscar país ou DDI...' },
    uiTranslations: { searchPlaceholder: 'Buscar país ou DDI...' },
    dropdownContainer: document.body,
    autoPlaceholder: 'aggressive',
    formatAsYouType: true,
    utilsScript: 'https://cdn.jsdelivr.net/npm/intl-tel-input@25.3.1/build/js/utils.js'
  });
}

function phoneCountryCode() {
  const dialCode = phoneWidget?.getSelectedCountryData()?.dialCode;
  return dialCode ? `+${dialCode}` : '+55';
}

function validatePhoneField(value, countryCode) {
  const number = digits(value);
  if (!number) return '';
  if (countryCode === '+55' && number.length !== 11) return 'O telefone do Brasil deve ter exatamente 11 dígitos.';
  if (countryCode !== '+55' && (number.length < 6 || number.length > 15)) return 'Informe um telefone válido para o país selecionado.';
  return '';
}

function selectPhoneCountry(countryCode) {
  if (!phoneWidget) return;
  const normalized = String(countryCode || '+55').replace(/\D/g, '');
  const countryData = phoneWidget.getCountryData?.()
    || window.intlTelInput.getCountryData?.()
    || window.intlTelInputGlobals?.getCountryData?.()
    || [];
  const country = countryData.find((item) => item.dialCode === normalized);
  phoneWidget.setCountry(country?.iso2 || 'br');
}

function setStudentFormTab(tabKey) {
  if (tabKey === 'attachments' && !$('student-has-medical-pendency')?.checked) {
    tabKey = 'personal';
  }
  document.querySelectorAll('.student-form-tab').forEach((tab) => {
    const isActive = tab.dataset.studentTab === tabKey;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('.student-form-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `student-tab-panel-${tabKey}`);
  });
}

function syncMedicalPendencyTab(enabled) {
  const isEnabled = Boolean(enabled);
  const checkbox = $('student-has-medical-pendency');
  if (checkbox) checkbox.checked = isEnabled;
  const tabBtn = $('student-tab-btn-attachments');
  if (tabBtn) tabBtn.classList.toggle('hidden', !isEnabled);
  const panel = $('student-tab-panel-attachments');
  if (!isEnabled && panel && !panel.classList.contains('hidden')) {
    setStudentFormTab('personal');
  }
}

function syncMedicalCertificateState(enabled) {
  const isEnabled = Boolean(enabled);
  const checkbox = $('student-has-medical-certificate');
  if (checkbox) checkbox.checked = isEnabled;
  const fields = $('student-medical-certificate-fields');
  if (fields) fields.classList.toggle('hidden', !isEnabled);
  const yesBtn = $('student-cert-yes-btn');
  const noBtn = $('student-cert-no-btn');
  if (yesBtn) {
    yesBtn.classList.toggle('current', isEnabled);
    yesBtn.classList.toggle('secondary', !isEnabled);
    yesBtn.setAttribute('aria-pressed', String(isEnabled));
  }
  if (noBtn) {
    noBtn.classList.toggle('current', !isEnabled);
    noBtn.classList.toggle('secondary', isEnabled);
    noBtn.setAttribute('aria-pressed', String(!isEnabled));
  }
}

function renderMedicalCertificatePreview({ url = '', name = '', mime = '' } = {}) {
  setValue('student-medical-cert-url', url || '');
  setValue('student-medical-cert-name', name || '');
  setValue('student-medical-cert-mime', mime || '');
  const preview = $('student-medical-cert-preview');
  const removeBtn = $('student-medical-cert-remove');
  const pickBtn = $('student-medical-cert-pick');
  if (!preview) return;
  preview.replaceChildren();
  if (!url) {
    preview.classList.add('hidden');
    removeBtn?.classList.add('hidden');
    if (pickBtn) pickBtn.textContent = 'Selecionar arquivo';
    return;
  }
  preview.classList.remove('hidden');
  removeBtn?.classList.remove('hidden');
  if (pickBtn) pickBtn.textContent = 'Trocar arquivo';

  const isImage = /^image\//i.test(mime) || /\.(jpg|jpeg|png|webp)$/i.test(url);
  if (isImage) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = name || 'Atestado médico';
    img.className = 'medical-cert-thumb';
    preview.appendChild(img);
  } else {
    const badge = document.createElement('span');
    badge.className = 'medical-cert-pdf-badge';
    badge.textContent = 'PDF';
    preview.appendChild(badge);
  }

  const meta = document.createElement('div');
  meta.className = 'medical-cert-meta';
  const title = document.createElement('strong');
  title.textContent = name || url.split('/').pop() || 'Atestado médico';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = 'medical-cert-open-link';
  link.textContent = isImage ? 'Abrir imagem em nova aba' : 'Abrir PDF em nova aba';
  meta.append(title, link);
  preview.appendChild(meta);
}

async function uploadMedicalCertificateFile(file) {
  if (!file) return;
  const statusEl = $('student-medical-cert-status');
  const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  if (!allowed.includes(file.type)) {
    if (statusEl) statusEl.textContent = 'Formato inválido. Envie PDF, JPG, PNG ou WEBP.';
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    if (statusEl) statusEl.textContent = 'O arquivo excede o limite de 10 MB.';
    return;
  }
  if (statusEl) statusEl.textContent = 'Enviando atestado médico...';
  const formData = new FormData();
  formData.append('file', file);
  try {
    const response = await fetch(`${API}/api/members/detail/medical-attachment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: formData
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    renderMedicalCertificatePreview({ url: data.location, name: data.name || file.name, mime: data.mime_type || file.type });
    if (statusEl) statusEl.textContent = 'Atestado anexado com sucesso. Clique em Salvar para confirmar no cadastro.';
  } catch (error) {
    if (statusEl) statusEl.textContent = `Erro ao enviar anexo: ${error.message}`;
  }
}

function renderStudentViewAttachments(item = {}) {
  const box = $('student-view-attachments');
  if (!box) return;
  box.replaceChildren();
  if (!item.has_medical_pendency) {
    const p = document.createElement('p');
    p.textContent = 'Nenhuma pendência médica registrada.';
    box.appendChild(p);
    return;
  }

  const lines = document.createElement('div');
  lines.className = 'student-view-attachment-summary';

  const statusLine = document.createElement('p');
  statusLine.innerHTML = `<strong>Pendência médica:</strong> Sim · <strong>Possui atestado médico:</strong> ${item.has_medical_certificate ? 'Sim' : 'Não'}`;
  lines.appendChild(statusLine);

  if (item.has_medical_certificate) {
    const details = [];
    if (item.medical_certificate_issued_at) details.push(`Emissão: ${dateOnly(item.medical_certificate_issued_at)}`);
    if (item.medical_certificate_expires_at) details.push(`Validade: ${dateOnly(item.medical_certificate_expires_at)}`);
    if (item.medical_certificate_doctor) details.push(`Médico/CRM: ${item.medical_certificate_doctor}`);
    if (details.length) {
      const metaP = document.createElement('p');
      metaP.textContent = details.join(' · ');
      lines.appendChild(metaP);
    }

    if (item.medical_certificate_url) {
      const link = document.createElement('a');
      link.href = item.medical_certificate_url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'button secondary mini-action-btn medical-view-download-link';
      link.textContent = `Abrir atestado (${item.medical_certificate_name || 'arquivo'})`;
      lines.appendChild(link);
    }
  }

  const notesText = plainText(item.medical_certificate_notes);
  if (notesText && notesText !== '-') {
    const notesP = document.createElement('p');
    notesP.textContent = `Observações: ${notesText}`;
    lines.appendChild(notesP);
  }

  box.appendChild(lines);
}

let availablePlans = [];
async function loadPlans() {
  if (availablePlans.length > 0) return availablePlans;
  try {
    const res = await req('/api/plans');
    availablePlans = (res.data || []).filter((p) => p.is_active);
  } catch (_) {
    availablePlans = [];
  }
  return availablePlans;
}

async function populatePlansSelect(selectedPlanId = '') {
  const select = $('student-plan');
  if (!select) return;
  const plans = await loadPlans();
  select.innerHTML = '<option value="">Sem plano vinculado</option>' + plans.map((p) => {
    const price = (Number(p.price_cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    return `<option value="${p.id}">${p.name} (${price})</option>`;
  }).join('');
  if (selectedPlanId) {
    select.value = selectedPlanId;
  } else if (plans.length > 0 && !select.value) {
    select.value = plans[0].id;
  }
}

function openModal(item = {}) {
  $('student-form-panel').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  if ($('student-form-title')) {
    $('student-form-title').textContent = item?.id ? 'Editar cadastro' : 'Adicionar aluno';
  }
  setStudentFormTab('personal');
  setValue('student-id', item.id);
  setValue('student-name', item.name);
  setValue('student-cpf', item.cpf ? formatCpf(item.cpf) : '');
  setValue('student-rg', item.rg || item.document);
  setValue('student-email', item.email);
  setValue('student-birth', item.birth_date ? String(item.birth_date).slice(0, 10) : '');
  const countryCode = item.phone_country_code || '+55';
  selectPhoneCountry(countryCode);
  setValue('student-phone', countryCode === '+55' ? formatPhone(item.phone) : item.phone);

  const todayIso = new Date().toISOString().slice(0, 10);
  const rawEnrollment = item.enrollment_date || (item.starts_at ? String(item.starts_at).slice(0, 10) : (item.created_at ? String(item.created_at).slice(0, 10) : todayIso));
  const cleanEnrollment = rawEnrollment.slice(0, 10);
  setValue('student-enrollment-date', cleanEnrollment);

  let initialDueDay = item.due_day || item.membership_due_day;
  if (!initialDueDay && cleanEnrollment) {
    const parts = cleanEnrollment.split('-');
    if (parts.length === 3) initialDueDay = parseInt(parts[2], 10);
  }
  setValue('student-due-day', initialDueDay || 13);
  populatePlansSelect(item.plan_id);

  setValue('student-emergency-name', item.emergency_contact_name || (item.emergency_contact || '').split('|')[0]?.trim());
  setValue('student-emergency-phone', item.emergency_contact_phone || (item.emergency_contact || '').split('|')[1]?.trim());
  setValue('student-postal-code', formatCep(item.postal_code));
  setValue('student-street', item.street);
  setValue('student-address-number', item.address_number);
  setValue('student-address-complement', item.address_complement);
  setValue('student-neighborhood', item.neighborhood);
  setValue('student-city', item.city);
  setValue('student-state', item.state);
  setValue('student-country', item.country || 'Brasil');
  const richIds = ['student-objective', 'student-allergies', 'student-medical', 'student-nutrition', 'student-notes', 'student-medical-cert-notes'];
  AcademiaRichEditor.setScope(richIds, `member:${item.id || 'new'}`);
  setValue('student-objective', item.objective, { preserveDraft: true });
  setValue('student-allergies', item.allergies, { preserveDraft: true });
  setValue('student-medical', item.medical_notes, { preserveDraft: true });
  setValue('student-nutrition', item.nutrition_notes, { preserveDraft: true });
  setValue('student-notes', item.notes, { preserveDraft: true });
  setValue('student-medical-cert-notes', item.medical_certificate_notes, { preserveDraft: true });
  syncMedicalPendencyTab(Boolean(item.has_medical_pendency));
  syncMedicalCertificateState(Boolean(item.has_medical_certificate));
  setValue('student-medical-cert-issued', item.medical_certificate_issued_at ? String(item.medical_certificate_issued_at).slice(0, 10) : '');
  setValue('student-medical-cert-expires', item.medical_certificate_expires_at ? String(item.medical_certificate_expires_at).slice(0, 10) : '');
  setValue('student-medical-cert-doctor', item.medical_certificate_doctor || '');
  if ($('student-medical-cert-status')) $('student-medical-cert-status').textContent = '';
  renderMedicalCertificatePreview({
    url: item.medical_certificate_url || '',
    name: item.medical_certificate_name || '',
    mime: item.medical_certificate_mime || ''
  });
  AcademiaRichEditor.restoreDraft(richIds);
  setTimeout(() => $('student-name').focus(), 50);
}

function closeModal() {
  $('student-form-panel').classList.add('hidden');
  document.body.style.overflow = '';
  $('student-form').reset();
  setValue('student-country', 'Brasil');
  setValue('student-enrollment-date', '');
  setValue('student-due-day', '13');
  setValue('student-plan', '');
  syncMedicalPendencyTab(false);
  syncMedicalCertificateState(false);
  setValue('student-medical-cert-issued', '');
  setValue('student-medical-cert-expires', '');
  setValue('student-medical-cert-doctor', '');
  if ($('student-medical-cert-status')) $('student-medical-cert-status').textContent = '';
  renderMedicalCertificatePreview({});
  ['student-objective', 'student-allergies', 'student-medical', 'student-nutrition', 'student-notes', 'student-medical-cert-notes'].forEach((id) => AcademiaRichEditor.clearValue(id));
  selectPhoneCountry('+55');
}

function structuredAddress() {
  const parts = [
    [val('student-street'), val('student-address-number')].filter(Boolean).join(', '),
    val('student-address-complement'), val('student-neighborhood'),
    [val('student-city'), val('student-state')].filter(Boolean).join(' - '),
    formatCep(val('student-postal-code')), val('student-country')
  ].filter(Boolean);
  return parts.join(' | ');
}

async function save(event) {
  event.preventDefault();
  const email = val('student-email');
  const cpf = digits(val('student-cpf'));
  if (!val('student-name')) { setStudentFormTab('personal'); $('students-status').textContent = 'Informe o nome completo.'; $('student-name').focus(); return; }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setStudentFormTab('personal'); $('students-status').textContent = 'Informe um e-mail válido.'; $('student-email').focus(); return; }
  if (cpf && cpf.length !== 11) { setStudentFormTab('personal'); $('students-status').textContent = 'O CPF deve possuir 11 dígitos.'; $('student-cpf').focus(); return; }

  const countryCode = phoneCountryCode();
  const phoneError = validatePhoneField(val('student-phone'), countryCode);
  if (phoneError) { setStudentFormTab('personal'); $('students-status').textContent = phoneError; $('student-phone').focus(); return; }
  const emergencyName = val('student-emergency-name');
  const emergencyPhone = digits(val('student-emergency-phone'));
  if (emergencyPhone && emergencyPhone.length !== 11) { setStudentFormTab('emergency'); $('students-status').textContent = 'O telefone de emergência deve ter 11 dígitos no Brasil.'; $('student-emergency-phone').focus(); return; }

  const enrollmentDate = val('student-enrollment-date') || new Date().toISOString().slice(0, 10);
  const dueDay = parseInt(val('student-due-day'), 10) || 13;
  const planId = val('student-plan') || null;

  const richIds = ['student-objective', 'student-allergies', 'student-medical', 'student-nutrition', 'student-notes', 'student-medical-cert-notes'];
  let richValues;
  try {
    richValues = await AcademiaRichEditor.prepare(richIds);
  } catch (error) {
    $('students-status').textContent = error.message;
    return;
  }

  const hasMedicalPendency = Boolean($('student-has-medical-pendency')?.checked);
  const hasMedicalCertificate = hasMedicalPendency && Boolean($('student-has-medical-certificate')?.checked);

  try {
    $('save-student-button').disabled = true;
    const saved = await req('/api/members/detail/save', {
      method: 'POST',
      body: JSON.stringify({
        member_id: val('student-id') || undefined,
        name: val('student-name'), cpf: cpf || null, rg: val('student-rg') || null,
        document: val('student-rg') || cpf || null, email: email || null,
        phone_country_code: countryCode || null, phone: digits(val('student-phone')) || null,
        birth_date: val('student-birth') || null,
        enrollment_date: enrollmentDate,
        due_day: dueDay,
        plan_id: planId,
        emergency_contact_name: emergencyName || null, emergency_contact_phone: emergencyPhone || null,
        emergency_contact: [emergencyName, emergencyPhone].filter(Boolean).join(' | ') || null,
        postal_code: digits(val('student-postal-code')) || null, street: val('student-street') || null,
        address_number: val('student-address-number') || null, address_complement: val('student-address-complement') || null,
        neighborhood: val('student-neighborhood') || null, city: val('student-city') || null,
        state: val('student-state') || null, country: val('student-country') || 'Brasil',
        address: structuredAddress() || null, objective: richValues['student-objective'] || null,
        allergies: richValues['student-allergies'] || null, medical_notes: richValues['student-medical'] || null,
        nutrition_notes: richValues['student-nutrition'] || null, notes: richValues['student-notes'] || null,
        has_medical_pendency: hasMedicalPendency,
        has_medical_certificate: hasMedicalCertificate,
        medical_certificate_url: hasMedicalCertificate ? (val('student-medical-cert-url') || null) : null,
        medical_certificate_name: hasMedicalCertificate ? (val('student-medical-cert-name') || null) : null,
        medical_certificate_mime: hasMedicalCertificate ? (val('student-medical-cert-mime') || null) : null,
        medical_certificate_issued_at: hasMedicalCertificate ? (val('student-medical-cert-issued') || null) : null,
        medical_certificate_expires_at: hasMedicalCertificate ? (val('student-medical-cert-expires') || null) : null,
        medical_certificate_doctor: hasMedicalCertificate ? (val('student-medical-cert-doctor') || null) : null,
        medical_certificate_notes: hasMedicalPendency ? (richValues['student-medical-cert-notes'] || null) : null
      })
    });
    AcademiaRichEditor.markSaved(richIds);
    closeModal();
    await load();
    const access = saved.student_access;
    if (access?.account_created) {
      const emailState = access.email_delivery === 'sent'
        ? 'As credenciais foram enviadas por e-mail.'
        : 'O envio automático de e-mail está pendente; confirme a configuração de e-mail.';
      $('students-status').textContent = `Cadastro salvo. Acesso criado: ${access.account_email} · senha inicial ${access.initial_password}. No primeiro login, o aluno deverá trocar a senha. ${emailState}`;
    } else if (access?.error === 'email_ja_vinculado_a_outro_aluno') {
      $('students-status').textContent = 'Cadastro salvo, mas o e-mail já está vinculado a outro aluno. Use outro e-mail para criar o acesso web.';
    } else if (!access?.account_email) {
      $('students-status').textContent = 'Cadastro salvo. Informe um e-mail para criar o acesso web com a senha inicial.';
    } else {
      $('students-status').textContent = 'Cadastro salvo com sucesso.';
    }
  } catch (error) {
    const labels = { cpf_ja_cadastrado: 'Este CPF já pertence a outro aluno.', email_invalido: 'Informe um e-mail válido.', cpf_invalido: 'O CPF deve possuir 11 dígitos.', telefone_invalido: 'O telefone precisa ter a quantidade correta de dígitos.' };
    $('students-status').textContent = labels[error.message] || `Erro ao salvar: ${error.message}`;
  } finally {
    $('save-student-button').disabled = false;
  }
}

async function toggle(item) {
  try {
    await req(item.status === 'active' ? '/api/members/deactivate' : '/api/members/activate', { method: 'POST', body: JSON.stringify({ member_id: item.id }) });
    await load();
  } catch (error) { $('students-status').textContent = `Erro: ${error.message}`; }
}

function credentialRemainingSeconds() {
  if (!credentialExpiresAt) return 0;
  return Math.max(0, Math.ceil((credentialExpiresAt.getTime() - Date.now()) / 1000));
}

function updateCredentialCountdown() {
  const remaining = credentialRemainingSeconds();
  $('credential-countdown').textContent = credentialExpiresAt ? `Muda em ${remaining} segundo(s)` : 'Credencial temporária indisponível';
  const ratio = credentialTtlSeconds > 0 ? Math.min(1, Math.max(0, remaining / credentialTtlSeconds)) : 0;
  $('credential-progress-bar').style.width = `${ratio * 100}%`;
  if (credentialExpiresAt && remaining <= 2 && credentialMemberId && !credentialRequestInFlight && !$('credential-preview-modal').classList.contains('hidden')) {
    void loadCredentialPreview({ silent: true });
  }
}

function setCredentialAccessState(access = {}) {
  const allowed = access.allowed === true;
  const dot = $('credential-state-dot');
  dot.classList.toggle('allowed', allowed);
  dot.classList.toggle('blocked', !allowed);
  $('credential-state-label').textContent = allowed ? 'Acesso liberado' : 'Acesso bloqueado';
}

async function drawCredentialQr(payload, dataUrl = '') {
  const canvas = $('credential-preview-qr');
  const empty = $('credential-qr-empty');
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (dataUrl) {
    await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => { context.drawImage(image, 0, 0, canvas.width, canvas.height); resolve(); }; image.onerror = reject; image.src = dataUrl; });
    empty.classList.add('hidden');
    return;
  }
  if (!payload || !window.QRCode?.toCanvas) { empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  await window.QRCode.toCanvas(canvas, payload, {
    width: 220,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#111111', light: '#ffffff' }
  });
}

function setCredentialPreviewStatus(message = '') {
  const status = $('credential-preview-status');
  status.textContent = message;
  status.classList.toggle('hidden', !message);
}

async function loadCredentialPreview({ silent = false } = {}) {
  if (!credentialMemberId || credentialRequestInFlight) return;
  credentialRequestInFlight = true;
  if (!silent) setCredentialPreviewStatus('');
  try {
    const result = await req('/api/access/member-credential/preview', {
      method: 'POST',
      body: JSON.stringify({ member_id: credentialMemberId })
    });
    const dynamic = result.dynamic || {};
    const offline = result.offline || {};
    const access = result.access || {};
    const member = result.member || {};

    $('credential-student-name').textContent = member.name || 'Aluno';
    $('offline-registration-number').textContent = offline.registration_number || '------';
    $('offline-pin').textContent = offline.pin || '----';
    $('credential-dynamic-code').textContent = formatDynamicCode(dynamic.access_code);
    credentialExpiresAt = dynamic.expires_at ? new Date(dynamic.expires_at) : null;
    credentialTtlSeconds = Number(dynamic.ttl_seconds || 30);
    setCredentialAccessState(access);
    await drawCredentialQr(dynamic.qr_payload || '', dynamic.qr_data_url || '');
    setCredentialPreviewStatus(access.allowed ? '' : (access.message || 'O acesso deste aluno está bloqueado.'));
    updateCredentialCountdown();
  } catch (error) {
    credentialExpiresAt = null;
    setCredentialPreviewStatus(`Erro: ${error.message}`);
    $('credential-dynamic-code').textContent = '--- ---';
    await drawCredentialQr('');
  } finally {
    credentialRequestInFlight = false;
  }
}

function openCredentialPreview(item) {
  credentialMemberId = item.id;
  credentialExpiresAt = null;
  $('credential-preview-modal').classList.remove('hidden');
  $('credential-preview-modal').setAttribute('aria-hidden', 'false');
  $('credential-student-name').textContent = item.name || 'Aluno';
  setCredentialPreviewStatus('');
  $('offline-registration-number').textContent = '------';
  $('offline-pin').textContent = '----';
  $('credential-dynamic-code').textContent = '--- ---';
  document.body.classList.add('modal-open');
  document.body.style.overflow = 'hidden';
  if (credentialTimer) window.clearInterval(credentialTimer);
  credentialTimer = window.setInterval(updateCredentialCountdown, 1000);
  void loadCredentialPreview();
}

function closeCredentialPreview() {
  credentialMemberId = '';
  credentialExpiresAt = null;
  $('credential-preview-modal').classList.add('hidden');
  $('credential-preview-modal').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
  document.body.style.overflow = '';
  if (credentialTimer) window.clearInterval(credentialTimer);
  credentialTimer = null;
}

async function resetOfflinePin() {
  if (!credentialMemberId) return;
  const confirmed = window.confirm('Gerar um novo PIN de 4 dígitos? O PIN anterior deixará de funcionar imediatamente.');
  if (!confirmed) return;
  const buttonElement = $('reset-offline-pin');
  buttonElement.disabled = true;
  try {
    const result = await req('/api/access/member-offline-pin/reset', {
      method: 'POST',
      body: JSON.stringify({ member_id: credentialMemberId })
    });
    $('offline-registration-number').textContent = result.registration_number || '------';
    $('offline-pin').textContent = result.pin || '----';
    setCredentialPreviewStatus('Novo PIN gerado.');
  } catch (error) {
    setCredentialPreviewStatus(`Erro: ${error.message}`);
  } finally {
    buttonElement.disabled = false;
  }
}

async function lookupCep(rawCep) {
  const clean = digits(rawCep);
  if (clean.length !== 8) return;
  const statusEl = $('student-cep-status');
  if (statusEl) statusEl.textContent = 'Buscando CEP...';
  try {
    const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
    if (!res.ok) throw new Error('CEP não encontrado');
    const data = await res.json();
    if (data.erro) {
      if (statusEl) statusEl.textContent = 'CEP não encontrado.';
      return;
    }
    if (data.logradouro) setValue('student-street', data.logradouro);
    if (data.bairro) setValue('student-neighborhood', data.bairro);
    if (data.localidade) setValue('student-city', data.localidade);
    if (data.uf) setValue('student-state', data.uf.toUpperCase());
    setValue('student-country', 'Brasil');
    if (statusEl) statusEl.textContent = '';
    $('student-address-number')?.focus();
  } catch (_) {
    if (statusEl) statusEl.textContent = '';
  }
}

const defaultCountries = [
  'Brasil', 'Afeganistão', 'África do Sul', 'Albânia', 'Alemanha', 'Andorra', 'Angola', 'Argentina',
  'Armênia', 'Austrália', 'Áustria', 'Azerbaijão', 'Bahamas', 'Bangladesh', 'Bélgica', 'Belize',
  'Bolívia', 'Bósnia e Herzegovina', 'Botsuana', 'Bulgária', 'Cabo Verde', 'Camarões', 'Camboja',
  'Canadá', 'Catar', 'Chile', 'China', 'Chipre', 'Colômbia', 'Coreia do Sul', 'Costa Rica',
  'Croácia', 'Cuba', 'Dinamarca', 'Egito', 'Emirados Árabes Unidos', 'Equador', 'Eslováquia',
  'Eslovênia', 'Espanha', 'Estados Unidos', 'Estônia', 'Filipinas', 'Finlândia', 'França',
  'Gana', 'Grécia', 'Guatemala', 'Haiti', 'Honduras', 'Hungria', 'Índia', 'Indonésia', 'Irlanda',
  'Islândia', 'Israel', 'Itália', 'Jamaica', 'Japão', 'Jordânia', 'Líbano', 'Luxemburgo',
  'Malásia', 'Marrocos', 'México', 'Moçambique', 'Noruega', 'Nova Zelândia', 'Países Baixos',
  'Panamá', 'Paraguai', 'Peru', 'Polônia', 'Portugal', 'Reino Unido', 'República Dominicana',
  'República Tcheca', 'Romênia', 'Rússia', 'Senegal', 'Singapura', 'Suécia', 'Suíça', 'Tailândia',
  'Turquia', 'Ucrânia', 'Uruguai', 'Venezuela', 'Vietnã'
];

async function populateCountries() {
  const select = $('student-country');
  if (!select) return;
  const currentVal = select.value || 'Brasil';
  let countries = [...defaultCountries];
  try {
    const res = await fetch('https://restcountries.com/v3.1/all?fields=translations,name').then((r) => r.json());
    if (Array.isArray(res) && res.length) {
      const names = res.map((c) => c.translations?.por?.common || c.name?.common).filter(Boolean);
      countries = Array.from(new Set(['Brasil', ...names.sort((a, b) => a.localeCompare(b, 'pt-BR'))]));
    }
  } catch (_) {}
  select.innerHTML = '';
  for (const country of countries) {
    const opt = document.createElement('option');
    opt.value = country;
    opt.textContent = country;
    if (country === currentVal) opt.selected = true;
    select.appendChild(opt);
  }
}

$('new-student-button').onclick = () => openModal();
$('student-search-toggle').onclick = () => {
  const wrapper = $('student-search-wrap');
  const isHidden = wrapper.classList.toggle('hidden');
  $('student-search-toggle').setAttribute('aria-expanded', String(!isHidden));
  if (!isHidden) $('student-search').focus();
};
$('close-student-modal').onclick = closeModal;
$('close-student-view-modal').onclick = closeStudentViewModal;
document.querySelectorAll('.student-form-tab').forEach((button) => button.addEventListener('click', () => setStudentFormTab(button.dataset.studentTab)));
$('student-has-medical-pendency')?.addEventListener('change', (event) => {
  syncMedicalPendencyTab(event.target.checked);
});
$('student-cert-yes-btn')?.addEventListener('click', () => syncMedicalCertificateState(true));
$('student-cert-no-btn')?.addEventListener('click', () => syncMedicalCertificateState(false));
$('student-medical-cert-pick')?.addEventListener('click', () => $('student-medical-cert-file')?.click());
$('student-medical-cert-file')?.addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) void uploadMedicalCertificateFile(file);
});
$('student-medical-cert-remove')?.addEventListener('click', () => {
  renderMedicalCertificatePreview({});
  if ($('student-medical-cert-status')) $('student-medical-cert-status').textContent = 'Anexo removido. Salve o cadastro para confirmar.';
});
document.querySelectorAll('[data-student-view-tab]').forEach((button) => button.addEventListener('click', () => setStudentViewTab(button.dataset.studentViewTab)));
document.querySelectorAll('[data-student-info-tab]').forEach((button) => button.addEventListener('click', () => setStudentInfoTab(button.dataset.studentInfoTab)));
$('student-view-new-assessment').onclick = openStudentAssessmentModal;
$('student-view-summary').onclick = openStudentSummary;
$('student-view-ai-reload-button')?.addEventListener('click', () => {
  if (activeStudentView) void loadStudentAi(activeStudentView.id);
});
if ($('student-view-ai-history-button')) {
  $('student-view-ai-history-button').onclick = openStudentAiHistoryModal;
}
$('student-view-new-goal').onclick = openStudentGoalModal;
$('student-assessment-form').addEventListener('submit', saveStudentAssessment);
$('student-goal-form').addEventListener('submit', saveStudentGoal);
$('close-student-assessment-modal').onclick = $('cancel-student-assessment').onclick = () => setStudentContextModal('student-assessment-modal', false);
$('close-student-goal-modal').onclick = $('cancel-student-goal').onclick = () => setStudentContextModal('student-goal-modal', false);
$('close-student-summary-modal').onclick = () => setStudentContextModal('student-summary-modal', false);
$('close-student-ai-history-modal').onclick = () => setStudentContextModal('student-ai-history-modal', false);
for (const id of ['student-assessment-modal', 'student-goal-modal', 'student-summary-modal', 'student-ai-history-modal']) $(id).addEventListener('click', (event) => { if (event.target === $(id)) setStudentContextModal(id, false); });
$('cancel-student-button').onclick = closeModal;
$('student-form').addEventListener('submit', save);
$('student-enrollment-date')?.addEventListener('change', (e) => {
  const d = e.target.value;
  if (d) {
    const parts = d.split('-');
    if (parts.length === 3) {
      const day = parseInt(parts[2], 10);
      if (!isNaN(day) && day >= 1 && day <= 31) {
        $('student-due-day').value = day;
      }
    }
  }
});
$('student-search').oninput = () => { currentPage = 1; render(); };
['student-search-field', 'student-status-filter', 'student-payment-filter', 'student-training-filter'].forEach((id) => {
  $(id).addEventListener('change', () => { currentPage = 1; render(); });
});
$('student-cpf').addEventListener('input', (event) => { event.target.value = formatCpf(event.target.value); });
$('student-phone').addEventListener('input', (event) => { if (phoneWidget?.getSelectedCountryData()?.iso2 === 'br') event.target.value = formatPhone(event.target.value); });
$('student-emergency-phone').addEventListener('input', (event) => { event.target.value = formatPhone(event.target.value); });
$('student-postal-code').addEventListener('input', (event) => {
  event.target.value = formatCep(event.target.value);
  const clean = digits(event.target.value);
  if (clean.length === 8) void lookupCep(clean);
});
$('student-postal-code').addEventListener('blur', (event) => {
  const clean = digits(event.target.value);
  if (clean.length === 8) void lookupCep(clean);
});
$('close-credential-preview').onclick = closeCredentialPreview;
$('reset-offline-pin').onclick = resetOfflinePin;
$('credential-preview-modal').addEventListener('click', (event) => {
  if (event.target === $('credential-preview-modal')) closeCredentialPreview();
});
$('student-view-modal').addEventListener('click', (event) => {
  if (event.target === $('student-view-modal')) closeStudentViewModal();
});
AcademiaRichEditor.initAll().catch((error) => { $('students-status').textContent = error.message; });
initPhoneWidget();
void populateCountries();
load();
