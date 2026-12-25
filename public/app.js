'use strict';
const $ = selector => document.querySelector(selector);
const storageKey = 'recipe-assistant-v1';
const uid = () => crypto.randomUUID();
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function instructionHTML(text) {
  const sentences = Schedule.instructionParts(text);
  return sentences.length < 2 ? escapeHTML(text) : `<span class="instruction-list" role="list">${sentences.map(sentence => `<span class="instruction-item" role="listitem">${escapeHTML(sentence)}</span>`).join('')}</span>`;
}
const localInput = date => {
  const d = new Date(date);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const defaultServe = new Date();
defaultServe.setDate(defaultServe.getDate() + 1);
defaultServe.setHours(15, 0, 0, 0);
let state = { serveAt: localInput(defaultServe), recipes: [], completed: {}, timers: [], collapsed: {}, reminders: [], started: {}, prepStarted: {} };
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) state = { ...state, ...JSON.parse(saved) };
} catch { showError('Could not load your saved plan. Browser storage may be unavailable.'); }
state = Schedule.migratePlan(state);
let lastTick = Date.now();
let audio;
let editingId;
let currentReminder;
let finishingAction;
let startingRecipeId;
let startingStepId;
const expandedDishes = new Set();
let forecastMinute = Math.floor(Date.now() / 60000);

function showError(message) {
  const banner = $('#finish-dialog').open ? $('#finish-error') : $('#action-dialog').open ? $('#action-error') : $('#start-dialog').open ? $('#start-error') : $('#add-dialog').open ? $('#add-error') : $('#edit-dialog').open ? $('#edit-error') : $('#servings-dialog').open ? $('#servings-error') : $('#banner');
  banner.hidden = false;
  banner.textContent = message;
}
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); }
  catch { showError('Could not save your plan in this browser. Check storage permissions or space.'); }
}
function fmtTime(timestamp) { return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function fmtDay(timestamp) { return new Date(timestamp).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); }
function fmtDateTime(timestamp) { return `${fmtDay(timestamp)} · ${fmtTime(timestamp)}`; }
function duration(minutes) { const h = Math.floor(minutes / 60), m = minutes % 60; return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ') || '0m'; }
function newRecipe(data, mealId, source = '') {
  return { id: uid(), name: data.name || 'Untitled recipe', mealId, source, sourceTotalMinutes: data.sourceTotalMinutes, reviewWarning: data.reviewWarning || '', notes: data.notes || '', finishEarly: 0, steps: data.steps.map(step => ({ id: uid(), action: step.action, minutes: step.minutes, phase: step.phase || 'cook', ovenC: step.ovenC ?? null })) };
}
function timingMessage(mismatch) {
  return `Estimated cook steps: ${duration(mismatch.cook)}; source total: ${duration(mismatch.total)}. Check the original recipe.`;
}
function recipeWarnings(recipe) {
  const mismatch = Schedule.timingMismatch(recipe);
  return [recipe.reviewWarning ? `AI import warning: ${recipe.reviewWarning}` : '', mismatch ? timingMessage(mismatch) : ''].filter(Boolean);
}
function renderRecipeMeta(element, recipe) {
  element.querySelector('.recipe-meta').textContent = `${recipe.steps.length} actions · ${duration(recipe.steps.reduce((sum, step) => sum + Number(step.minutes), 0))} total`;
  const warnings = recipeWarnings(recipe);
  const warning = element.querySelector('.timing-warning-message');
  warning.hidden = !warnings.length;
  warning.textContent = warnings.length ? `⚠ ${warnings.join(' ')}` : '';
  element.querySelector('.dismiss-ai-warning').hidden = !recipe.reviewWarning;
}
function scheduledEvents() { return Schedule.scheduleMeals(state.recipes, state.meals, state.completed, state.started); }
function hasStarted(id) { return Number.isFinite(state.started[id]); }
function sourceUrl(source) {
  if (!/^https?:\/\/\S+$/i.test(source.trim())) return null;
  try {
    const url = new URL(source.trim());
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
function resetChecks(recipe) {
  for (const step of recipe.steps) delete state.completed[step.id];
}
function phaseComplete(recipe, phase) {
  const steps = recipe.steps.filter(step => (step.phase || 'cook') === phase);
  return steps.length > 0 && steps.every(step => state.completed[step.id]);
}
function phaseStatus(recipe) {
  return { prep: phaseComplete(recipe, 'prep'), cook: phaseComplete(recipe, 'cook') };
}
function setCollapsed(recipeId, phase, collapsed) {
  state.collapsed[recipeId] ||= {};
  state.collapsed[recipeId][phase] = collapsed;
}
function updatePhaseStatus(recipe, before) {
  for (const phase of ['prep', 'cook']) {
    const complete = phaseComplete(recipe, phase);
    if (complete !== before[phase]) setCollapsed(recipe.id, phase, complete);
  }
}
function isCollapsed(recipe, phase) {
  return state.collapsed[recipe.id]?.[phase] ?? phaseComplete(recipe, phase);
}
function beep() {
  try {
    audio ||= new AudioContext();
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.connect(gain); gain.connect(audio.destination);
    oscillator.frequency.value = 660; gain.gain.value = 0.08;
    oscillator.start(); oscillator.stop(audio.currentTime + 0.35);
  } catch { /* Audio may not be available until the user interacts with the page. */ }
}
function alertUser(title, body) {
  beep();
  if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body });
}
function addTimer(name, minutes, startAt = Date.now(), recipeInfo = null) {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 10080) { showError('Timer duration must be between 0 and 10,080 minutes.'); return false; }
  state.timers.push({ id: uid(), name, end: startAt + minutes * 60000, notified: false, ...(recipeInfo || {}) });
  save(); renderTimers();
  return true;
}
function addRecipeTimer(meal, recipe, step, startAt) {
  const recipeTitle = `${meal.name} · ${recipe.name}`;
  return addTimer(`${recipeTitle}: ${step.action}`, step.minutes, startAt, { recipeId: recipe.id, stepId: step.id, recipeTitle, action: step.action });
}
function linkedTimers(recipe, step) {
  return state.timers.filter(timer => {
    const link = Schedule.timerLink(timer, state.recipes, state.meals);
    return link && !link.legacy && link.recipeId === recipe.id && link.stepId === step.id;
  });
}
function blockedByWait(recipeId, stepId) {
  const recipe = state.recipes.find(item => item.id === recipeId);
  if (!recipe) return false;
  const index = recipe.steps.findIndex(step => step.id === stepId);
  return state.timers.some(timer => timer.waitForCompletion && timer.recipeId === recipeId &&
    recipe.steps.findIndex(step => step.id === timer.stepId) >= 0 &&
    recipe.steps.findIndex(step => step.id === timer.stepId) < index);
}
function recipeTimerInfo(timer) {
  if (typeof timer.recipeTitle === 'string' && typeof timer.action === 'string') return { title: timer.recipeTitle, action: timer.action };
  let match = null;
  for (const recipe of state.recipes) {
    const meal = state.meals.find(item => item.id === recipe.mealId);
    if (!meal) continue;
    const title = `${meal.name} · ${recipe.name}`;
    if (timer.name.startsWith(`${title}: `) && (!match || title.length > match.title.length)) match = { title, action: timer.name.slice(title.length + 2) };
  }
  return match;
}
function mealOptions(selected) {
  return state.meals.map(meal => `<option value="${escapeHTML(meal.id)}" ${meal.id === selected ? 'selected' : ''}>${escapeHTML(meal.name)} · ${escapeHTML(fmtDateTime(meal.serveAt))}</option>`).join('');
}
function renderServings() {
  $('#servings').innerHTML = state.meals.map(meal => `<div class="serving-row" data-id="${escapeHTML(meal.id)}"><input class="serving-name" maxlength="100" aria-label="Serving name" value="${escapeHTML(meal.name)}"><input class="serving-time" type="datetime-local" aria-label="${escapeHTML(meal.name)} serving date and time" value="${escapeHTML(meal.serveAt)}"><button class="icon-button delete-serving" aria-label="Delete ${escapeHTML(meal.name)} serving" title="Delete serving">×</button></div>`).join('');
  renderServingSummary();
}
function renderServingSummary(now = Date.now()) {
  $('#serving-summary').innerHTML = state.meals.map(meal => {
    const recipes = state.recipes.filter(recipe => recipe.mealId === meal.id);
    const forecast = Schedule.servingForecast(recipes, meal.serveAt, state.completed, state.started, state.prepStarted, now);
    const expected = forecast.status === 'estimated' ? finishText(forecast) :
      forecast.status === 'ready' ? 'Ready' : forecast.status === 'empty' ? 'No dishes' : 'Unknown · unscheduled steps';
    const note = forecast.status === 'estimated' ? forecastNote(forecast) : '';
    return `<span class="serving-indicator" data-meal="${escapeHTML(meal.id)}"><strong>${escapeHTML(meal.name)}</strong> <span>Target ${escapeHTML(fmtDateTime(meal.serveAt))}</span> <span class="serving-expected">Expected: <b>${escapeHTML(expected)}</b></span>${note ? ` <small>${escapeHTML(note)}</small>` : ''}</span>`;
  }).join('');
}
function varianceText(milliseconds) {
  if (milliseconds === null) return '—';
  const minutes = Math.round(milliseconds / 60000);
  return minutes === 0 ? 'On schedule' : `${minutes > 0 ? '+' : '−'}${duration(Math.abs(minutes))}`;
}
function varianceClass(variance) {
  return variance !== null && Math.round(variance / 60000) > 0 ? 'behind' : variance !== null && Math.round(variance / 60000) < 0 ? 'ahead' : '';
}
function finishText(overview) {
  return overview.finish === null ? '—' : `${overview.runningLate ? 'At least ' : ''}${fmtDateTime(overview.finish)}`;
}
function forecastNote(overview) {
  return overview.overdue && overview.runningLate ? 'Overdue actions · final step over estimate' : overview.overdue ? 'Overdue · assumes start now' : overview.runningLate ? 'Final step over estimate' : '';
}
function warningBadge(kind, label, detail, id) {
  return `<span class="warning-wrap"><span class="${kind}-warning warning-trigger" tabindex="0" role="img" aria-label="${escapeHTML(label)}" aria-describedby="${id}">⚠ ${escapeHTML(label)}</span><span class="warning-tooltip" role="tooltip" id="${id}">${escapeHTML(detail)}</span></span>`;
}
function conflictDetails(conflict, recipeId) {
  const own = conflict.a.recipeId === recipeId ? conflict.a : conflict.b;
  const other = own === conflict.a ? conflict.b : conflict.a;
  return `${own.action} (${own.ovenC}°C) overlaps ${other.recipeName}: ${other.action} (${other.ovenC}°C).\nScheduled overlap: ${fmtDateTime(conflict.start)} → ${fmtDateTime(conflict.end)}.`;
}
function refreshForecasts(now) {
  renderServingSummary(now);
  document.querySelectorAll('.dish-card[data-recipe]').forEach(card => {
    const recipe = state.recipes.find(item => item.id === card.dataset.recipe);
    const meal = state.meals.find(item => item.id === recipe?.mealId);
    if (!recipe || !meal) return;
    const overview = Schedule.recipeOverview(recipe, meal.serveAt, state.completed, state.started, state.prepStarted, now);
    card.querySelector('.forecast-time').textContent = finishText(overview);
    const variance = card.querySelector('.forecast-variance');
    variance.textContent = varianceText(overview.variance);
    variance.className = `forecast-variance ${varianceClass(overview.variance)}`;
    const note = card.querySelector('.forecast-assumption');
    note.textContent = forecastNote(overview);
    note.hidden = !note.textContent;
    const nextTime = card.querySelector('.next-time');
    if (nextTime) nextTime.classList.toggle('overdue', Boolean(overview.next?.event && !overview.next.started && overview.next.event.start < now));
  });
}
function render() {
  renderServingSummary();
  const events = scheduledEvents();
  const conflicts = Schedule.ovenConflicts(events);
  const pending = events.filter(event => !state.completed[event.stepId]);
  $('#actions').innerHTML = pending.length ? pending.map(event => `<div class="action-row ${event.start < Date.now() && !hasStarted(event.stepId) ? 'overdue' : ''}" data-recipe="${escapeHTML(event.recipeId)}"><time>${escapeHTML(fmtDateTime(event.start))}${hasStarted(event.stepId) ? ' · started' : event.start < Date.now() ? ' · overdue' : ''}</time><label><input type="checkbox" class="complete" data-step="${escapeHTML(event.stepId)}"><span class="action-copy"><strong>${escapeHTML(event.mealName)} · ${escapeHTML(event.recipeName)}</strong><span class="action-instructions">${instructionHTML(event.action)}</span></span></label>${event.minutes > 0 || !hasStarted(event.stepId) ? `<button class="tiny-button start-step" data-recipe="${escapeHTML(event.recipeId)}" data-step="${escapeHTML(event.stepId)}">${event.minutes > 0 ? '◷ Start timer' : 'Mark started'}</button>` : ''}</div>`).join('') : '<p class="empty-steps">No pending cook actions.</p>';
  $('#recipe-count').textContent = state.recipes.length;
  $('#dishes').innerHTML = state.recipes.length ? state.recipes.map((recipe, index) => {
    const meal = state.meals.find(item => item.id === recipe.mealId);
    const steps = events.filter(event => event.recipeId === recipe.id);
    const prepSteps = recipe.steps.filter(step => step.phase === 'prep');
    const cookSteps = recipe.steps.filter(step => step.phase !== 'prep');
    const first = steps.find(step => step.stepId === cookSteps[0]?.id);
    const overview = Schedule.recipeOverview(recipe, meal.serveAt, state.completed, state.started, state.prepStarted);
    const next = overview.next;
    const source = recipe.source || '';
    const url = sourceUrl(source);
    const warnings = recipeWarnings(recipe);
    const ovenDetails = conflicts.filter(conflict => conflict.a.recipeId === recipe.id || conflict.b.recipeId === recipe.id).map(conflict => conflictDetails(conflict, recipe.id));
    const finished = recipe.steps.filter(step => state.completed[step.id]).length;
    return `<article class="dish-card" data-recipe="${escapeHTML(recipe.id)}"><div class="dish-head"><h3>${escapeHTML(recipe.name)}</h3><span class="dish-status status-${escapeHTML(overview.status.toLowerCase().replace(' ', '-'))}">${escapeHTML(overview.status)}</span>${ovenDetails.length ? warningBadge('oven', 'Oven conflict', `${ovenDetails.join('\n\n')}\n\nAssumes one oven.`, `oven-tip-${index}`) : ''}${warnings.length ? warningBadge('timing', 'Check recipe', warnings.join('\n\n'), `recipe-tip-${index}`) : ''}<button class="button edit-recipe" data-id="${escapeHTML(recipe.id)}">Edit</button></div>
      <div class="dish-overview"><div><span>Estimated finish</span><strong class="forecast-time">${escapeHTML(finishText(overview))}</strong><small>${escapeHTML(meal.name)}</small></div><div><span>+/− schedule</span><strong class="forecast-variance ${varianceClass(overview.variance)}">${escapeHTML(varianceText(overview.variance))}</strong><small class="forecast-assumption" ${forecastNote(overview) ? '' : 'hidden'}>${escapeHTML(forecastNote(overview))}</small></div></div>
      <div class="next-action" data-recipe="${escapeHTML(recipe.id)}"><span class="next-label">Next step</span>${next ? `<div class="next-content"><label><input type="checkbox" class="complete" data-step="${escapeHTML(next.step.id)}"><span>${instructionHTML(next.step.action)}</span></label>${!next.started ? `<button class="tiny-button start-step" data-recipe="${escapeHTML(recipe.id)}" data-step="${escapeHTML(next.step.id)}">${Number(next.step.minutes) > 0 ? '◷ Start' : 'Mark started'}</button>` : ''}</div><small class="next-time ${next.event && !next.started && next.event.start < Date.now() ? 'overdue' : ''}">${next.started ? 'In progress' : next.event ? escapeHTML(fmtDateTime(next.event.start)) : 'Prep · unscheduled'}</small>${next.step.phase === 'prep' && first ? `<small class="cook-start-hint">Cook start: ${escapeHTML(fmtDateTime(first.start))}</small>` : ''}` : `<small>${overview.status === 'Completed' ? 'All steps completed' : 'No steps'}</small>`}</div>
      <details class="dish-details" data-recipe="${escapeHTML(recipe.id)}" ${expandedDishes.has(recipe.id) ? 'open' : ''}><summary class="dish-details-summary">Steps &amp; recipe <span>${finished}/${recipe.steps.length}</span></summary>
      ${first ? `<div class="dish-start"><strong>Planned start ${escapeHTML(fmtDateTime(first.plannedStart))}</strong>${Number.isFinite(recipe.actualStart) ? `<span>Started ${escapeHTML(fmtDateTime(recipe.actualStart))}</span>` : ''}<button class="tiny-button set-start" data-id="${escapeHTML(recipe.id)}">${Number.isFinite(recipe.actualStart) ? 'Edit start' : 'Set start'}</button></div>` : '<div class="dish-start"><span>Cook start not scheduled</span></div>'}
      <details class="phase" data-recipe="${escapeHTML(recipe.id)}" data-phase="prep" ${isCollapsed(recipe, 'prep') ? '' : 'open'}><summary class="phase-heading"><span class="phase-name">PREP</span><span>unscheduled · ${prepSteps.filter(step => state.completed[step.id]).length}/${prepSteps.length}</span></summary>
      <div class="step-bars">${prepSteps.length ? prepSteps.map(step => `<div class="step-bar ${state.completed[step.id] ? 'done' : ''}"><div class="step-top"><label><input type="checkbox" class="complete" data-step="${escapeHTML(step.id)}" ${state.completed[step.id] ? 'checked' : ''}><span>${instructionHTML(step.action)}</span></label><div class="step-buttons">${Number.isFinite(state.prepStarted[step.id]) ? `<button class="tiny-button clear-prep-start" data-step="${escapeHTML(step.id)}">Clear start</button>` : ''}${step.minutes > 0 ? `<button class="tiny-button start-step" data-recipe="${escapeHTML(recipe.id)}" data-step="${escapeHTML(step.id)}">◷ Timer</button>` : ''}</div></div>${step.minutes > 0 || step.ovenC != null ? `<div class="step-time">${step.minutes > 0 ? `${escapeHTML(duration(Number(step.minutes)))} estimated` : ''} ${step.ovenC != null ? `<span class="oven-temp">Oven ${escapeHTML(step.ovenC)}°C</span>` : ''}</div>` : ''}</div>`).join('') : '<p class="empty-steps">No prep steps.</p>'}</div>
      </details><details class="phase" data-recipe="${escapeHTML(recipe.id)}" data-phase="cook" ${isCollapsed(recipe, 'cook') ? '' : 'open'}><summary class="phase-heading"><span class="phase-name">COOK</span><span>scheduled · ${steps.filter(step => state.completed[step.stepId]).length}/${steps.length}</span></summary>
      <div class="step-bars">${steps.length ? steps.map(step => {
        const done = Boolean(state.completed[step.stepId]);
        const when = step.minutes ? `${fmtDateTime(step.start)} → ${fmtDateTime(step.end)}` : `${fmtDateTime(step.start)} · instant action`;
        return `<div class="step-bar ${done ? 'done' : ''}"><div class="step-top"><label><input type="checkbox" class="complete" data-step="${escapeHTML(step.stepId)}" ${done ? 'checked' : ''}><span>${instructionHTML(step.action)}</span></label><div class="step-buttons">${hasStarted(step.stepId) ? `<button class="tiny-button edit-step-start" data-recipe="${escapeHTML(recipe.id)}" data-step="${escapeHTML(step.stepId)}">Edit start</button>` : ''}${step.minutes > 0 || !hasStarted(step.stepId) ? `<button class="tiny-button start-step" data-recipe="${escapeHTML(recipe.id)}" data-step="${escapeHTML(step.stepId)}">${step.minutes > 0 ? '◷ Timer' : 'Mark started'}</button>` : ''}</div></div>
          <div class="step-time">${hasStarted(step.stepId) ? 'Started · ' : ''}${escapeHTML(when)} <span>${step.ovenC != null ? `Oven ${escapeHTML(step.ovenC)}°C · ` : ''}${step.minutes ? escapeHTML(duration(step.minutes)) : ''}</span></div>
          ${step.minutes > 0 ? `<progress class="scheduled-progress" max="1" value="0" data-start="${step.start}" data-end="${step.end}" aria-label="Scheduled time elapsed for ${escapeHTML(step.action)}"></progress>` : ''}</div>`;
      }).join('') : '<p class="empty-steps">No cook steps scheduled.</p>'}</div></details>
      ${source ? url ? `<div class="dish-source"><a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">Original recipe ↗</a></div>` : `<details class="dish-source"><summary>Original recipe text</summary><pre>${escapeHTML(source)}</pre></details>` : ''}
      ${recipe.notes ? `<details class="dish-note"><summary>Notes</summary><p>${escapeHTML(recipe.notes)}</p></details>` : ''}</details></article>`;
  }).join('') : '<div class="empty dish-empty">No dishes yet. <button class="button primary open-add">+ Add recipe</button></div>';
  updateBars();
  renderTimers();
}
function updateBars() {
  const now = Date.now();
  document.querySelectorAll('.scheduled-progress').forEach(bar => {
    const start = Number(bar.dataset.start), end = Number(bar.dataset.end);
    bar.value = Math.max(0, Math.min(1, (now - start) / (end - start)));
  });
}
function renderEditor() {
  const recipe = state.recipes.find(item => item.id === editingId);
  const container = $('#recipe-editor'); container.replaceChildren();
  if (!recipe) return;
  const element = $('#recipe-template').content.firstElementChild.cloneNode(true);
  element.dataset.id = recipe.id;
  element.querySelector('.recipe-name').value = recipe.name;
  element.querySelector('.recipe-meal').innerHTML = mealOptions(recipe.mealId);
  element.querySelector('.finish-early').value = recipe.finishEarly;
  renderRecipeMeta(element, recipe);
  element.querySelector('.recipe-notes').hidden = !recipe.notes;
  element.querySelector('.recipe-notes p').textContent = recipe.notes || '';
  element.querySelector('.recipe-source').value = recipe.source || '';
  element.querySelector('.step-list').innerHTML = `<p class="step-caption">ACTION · PHASE · MINUTES · OVEN °C</p>` + recipe.steps.map((step, index) => `<div class="step-editor" data-step="${escapeHTML(step.id)}"><textarea class="step-action" rows="2" aria-label="Step action">${escapeHTML(step.action)}</textarea><select class="step-phase" aria-label="Step phase"><option value="prep" ${step.phase === 'prep' ? 'selected' : ''}>Prep</option><option value="cook" ${step.phase !== 'prep' ? 'selected' : ''}>Cook</option></select><input class="step-minutes" type="number" min="0" max="10080" step="0.1" value="${escapeHTML(step.minutes)}" aria-label="Step duration in minutes"><input class="step-oven" type="number" min="0" max="500" step="0.1" value="${escapeHTML(step.ovenC ?? '')}" placeholder="°C" aria-label="Oven temperature in Celsius, optional"><button class="icon-button delete-step" aria-label="Delete step">×</button>${index < recipe.steps.length - 1 ? `<button type="button" class="tiny-button merge-step" aria-label="Merge ${escapeHTML(step.action)} with next action">Merge with next ↓</button>` : ''}</div>`).join('');
  container.append(element);
  element.querySelectorAll('.step-action').forEach(resizeAction);
}
function resizeAction(input) {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight + 2}px`;
}
function openEditor(recipe) {
  editingId = recipe.id;
  $('#edit-error').hidden = true;
  renderEditor();
  $('#edit-dialog').showModal();
  $('#recipe-editor').querySelectorAll('.step-action').forEach(resizeAction);
}
function renderTimers() {
  const container = $('#timers');
  container.innerHTML = state.timers.length ? state.timers.map(timer => {
    const remaining = Math.max(0, Math.ceil((timer.end - Date.now()) / 1000));
    const time = `${String(Math.floor(remaining / 3600)).padStart(2, '0')}:${String(Math.floor(remaining % 3600 / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
    const info = recipeTimerInfo(timer);
    const body = info ? `<strong>${escapeHTML(info.title)}</strong><span class="action-instructions">${instructionHTML(info.action)}</span>` :
      timer.name.length > 100 ? `<span class="action-instructions">${instructionHTML(timer.name)}</span>` : `<strong>${escapeHTML(timer.name)}</strong>`;
    const link = Schedule.timerLink(timer, state.recipes, state.meals);
    const waiting = timer.waitForCompletion ? `<small>${link ? 'Waiting for timer' : 'Action unavailable; timer remains'}</small>` : '';
    return `<div class="timer-row ${remaining === 0 ? 'finished' : ''}"><div class="timer-copy">${body}${waiting}</div><time>${remaining === 0 ? 'Timer finished' : time}</time>${link ? `<button class="tiny-button finish-timer" data-id="${escapeHTML(timer.id)}">Done</button>` : ''}<button class="icon-button delete-timer" data-id="${escapeHTML(timer.id)}" aria-label="${timer.waitForCompletion && link ? 'Remove timer and cancel waiting' : 'Remove timer'}">×</button></div>`;
  }).join('') : '';
}
function openAdd() { $('#add-error').hidden = true; $('#add-meal').innerHTML = mealOptions(state.meals[0].id); $('#add-dialog').showModal(); }
$('#open-add').addEventListener('click', openAdd);
$('#edit-servings').addEventListener('click', () => { $('#servings-error').hidden = true; $('#servings-dialog').showModal(); });
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#read-photo').addEventListener('click', async () => {
  const file = $('#recipe-photo').files[0];
  if (!file) return showError('Choose a recipe photo first.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return showError('Choose a JPEG, PNG or WebP photo.');
  if (file.size > 5 * 1024 * 1024) return showError('Photo must be no larger than 5 MiB.');
  const button = $('#read-photo');
  const input = $('#recipe-input');
  button.disabled = true; $('#interpret').disabled = true; $('#manual').disabled = true;
  button.textContent = 'Reading photo…'; $('#add-error').hidden = true;
  try {
    const image = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the selected photo.'));
      reader.readAsDataURL(file);
    });
    const response = await fetch('/api/photo-text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not read the photo.');
    if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('The photo did not produce any readable text.');
    const separator = input.value.trim() ? '\n\n' : '';
    if ((input.value + separator + data.text).length > 60000) throw new Error('Combined recipe text exceeds 60,000 characters.');
    input.value += separator + data.text;
    $('#recipe-photo').value = '';
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false; $('#interpret').disabled = false; $('#manual').disabled = false;
    button.textContent = 'Read photo';
  }
});
$('#recipe-form').addEventListener('submit', async event => {
  event.preventDefault();
  const mealId = $('#add-meal').value;
  const source = $('#recipe-input').value.trim();
  const button = $('#interpret'); button.disabled = true; button.textContent = 'Interpreting…'; $('#add-error').hidden = true;
  try {
    const response = await fetch('/api/interpret', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: source }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not interpret the recipe.');
    if (!state.meals.some(meal => meal.id === mealId)) throw new Error('The selected serving was removed. Select a serving and try again.');
    const recipe = newRecipe(data, mealId, source); state.recipes.push(recipe); $('#recipe-input').value = ''; save(); render();
    if ($('#add-dialog').open) { $('#add-dialog').close(); openEditor(recipe); }
  } catch (error) { showError(error.message); }
  finally { button.disabled = false; button.textContent = '✳  Interpret recipe'; }
});
$('#manual').addEventListener('click', () => {
  const recipe = newRecipe({ name: 'New recipe', steps: [{ action: 'Describe the action', minutes: 0 }] }, $('#add-meal').value, $('#recipe-input').value.trim());
  $('#recipe-input').value = '';
  state.recipes.push(recipe); save(); render(); $('#add-dialog').close(); openEditor(recipe);
});
$('#add-serving').addEventListener('click', () => {
  state.meals.push({ id: uid(), name: 'New serving', serveAt: state.meals[0].serveAt });
  save(); renderServings(); render();
  $('#servings .serving-row:last-child .serving-name').focus();
});
$('#servings').addEventListener('change', event => {
  const row = event.target.closest('.serving-row');
  if (!row) return;
  const meal = state.meals.find(item => item.id === row.dataset.id);
  if (event.target.matches('.serving-name')) {
    const name = event.target.value.trim();
    if (!name) { showError('Enter a serving name.'); event.target.value = meal.name; return; }
    meal.name = name;
    event.target.value = name;
    row.querySelector('.serving-time').setAttribute('aria-label', `${name} serving date and time`);
    row.querySelector('.delete-serving').setAttribute('aria-label', `Delete ${name} serving`);
  } else if (event.target.matches('.serving-time')) {
    if (!event.target.value || !Number.isFinite(new Date(event.target.value).getTime())) { showError('Enter a valid serving date and time.'); event.target.value = meal.serveAt; return; }
    meal.serveAt = event.target.value;
  } else return;
  $('#servings-error').hidden = true;
  save(); renderServingSummary(); render();
});
$('#servings').addEventListener('click', event => {
  if (!event.target.matches('.delete-serving')) return;
  const id = event.target.closest('.serving-row').dataset.id;
  if (state.meals.length === 1) return showError('Keep at least one serving time.');
  if (state.recipes.some(recipe => recipe.mealId === id)) return showError('Reassign the dishes in this serving before deleting it.');
  state.meals = state.meals.filter(meal => meal.id !== id);
  $('#servings-error').hidden = true;
  save(); renderServings(); render();
});
$('#recipe-editor').addEventListener('change', event => {
  const card = event.target.closest('.recipe'); if (!card) return;
  const recipe = state.recipes.find(item => item.id === card.dataset.id);
  const before = phaseStatus(recipe);
  const step = recipe.steps.find(item => item.id === event.target.closest('.step-editor')?.dataset.step);
  const target = event.target;
  if (target.matches('.recipe-name')) { recipe.name = target.value.trim() || 'Untitled recipe'; target.value = recipe.name; }
  if (target.matches('.recipe-source')) {
    const source = target.value.trim();
    if (source !== (recipe.source || '')) delete recipe.sourceTotalMinutes;
    recipe.source = source;
  }
  if (target.matches('.recipe-meal')) {
    if (!state.meals.some(meal => meal.id === target.value)) { showError('Select an existing serving.'); target.value = recipe.mealId; return; }
    recipe.mealId = target.value;
  }
  if (target.matches('.step-phase')) {
    if (recipe.steps.some(item => hasStarted(item.id))) { showError('Clear recorded action starts before changing phases.'); target.value = step.phase || 'cook'; return; }
    const nextSteps = recipe.steps.map(item => item.id === step.id ? { ...item, phase: target.value } : item);
    if (!Schedule.validPhaseOrder(nextSteps)) {
      showError('Prep steps must come before cook steps. Change the steps at the boundary first.');
      target.value = step.phase || 'cook';
      return;
    }
    step.phase = target.value;
    delete state.prepStarted[step.id];
    $('#edit-error').hidden = true;
  }
  if (target.matches('.finish-early, .step-minutes')) {
    const n = Number(target.value);
    if (target.value === '' || !Number.isFinite(n) || n < 0 || n > 10080) {
      showError('Minutes must be between 0 and 10,080.');
      target.value = target.matches('.finish-early') ? recipe.finishEarly : step.minutes;
      return;
    }
    if (target.matches('.finish-early')) recipe.finishEarly = n; else step.minutes = n;
  }
  if (target.matches('.step-action')) {
    if (!target.value.trim()) { showError('An action cannot be empty.'); target.value = step.action; return; }
    step.action = target.value.trim();
  }
  if (target.matches('.step-oven')) {
    const n = target.value === '' ? null : Number(target.value);
    if (n !== null && (!Number.isFinite(n) || n < 0 || n > 500)) {
      showError('Oven temperature must be between 0 and 500°C, or blank.');
      target.value = step.ovenC ?? '';
      return;
    }
    step.ovenC = n;
    $('#edit-error').hidden = true;
  }
  renderRecipeMeta(card, recipe);
  updatePhaseStatus(recipe, before);
  save(); render();
});
$('#recipe-editor').addEventListener('input', event => {
  if (event.target.matches('.step-action')) resizeAction(event.target);
});
window.addEventListener('resize', () => {
  if ($('#edit-dialog').open) $('#recipe-editor').querySelectorAll('.step-action').forEach(resizeAction);
});
$('#recipe-editor').addEventListener('click', event => {
  const card = event.target.closest('.recipe'); if (!card) return;
  const recipe = state.recipes.find(item => item.id === card.dataset.id);
  const before = phaseStatus(recipe);
  if (event.target.matches('.dismiss-ai-warning')) {
    recipe.reviewWarning = '';
  } else if (event.target.matches('.delete-recipe')) {
    if (!confirm(`Delete ${recipe.name}?`)) return;
    resetChecks(recipe); for (const step of recipe.steps) { delete state.started[step.id]; delete state.prepStarted[step.id]; }
    expandedDishes.delete(recipe.id); delete state.collapsed[recipe.id]; state.recipes = state.recipes.filter(item => item.id !== recipe.id); $('#edit-dialog').close();
  } else if (event.target.matches('.add-prep')) {
    const firstCook = recipe.steps.findIndex(step => step.phase !== 'prep');
    recipe.steps.splice(firstCook < 0 ? recipe.steps.length : firstCook, 0, { id: uid(), action: 'Describe the action', minutes: 0, phase: 'prep' });
    setCollapsed(recipe.id, 'prep', false);
  } else if (event.target.matches('.add-cook')) {
    recipe.steps.push({ id: uid(), action: 'Describe the action', minutes: 0, phase: 'cook' });
    setCollapsed(recipe.id, 'cook', false);
  }
  else if (event.target.matches('.delete-step')) {
    const id = event.target.closest('.step-editor').dataset.step;
    if (recipe.steps.find(step => step.phase !== 'prep')?.id === id && Number.isFinite(recipe.actualStart)) {
      if (!confirm('Deleting this action will clear the recorded dish start and recalculate the schedule. Continue?')) return;
      delete recipe.actualStart; delete recipe.fixedTimes;
    }
    delete state.started[id]; delete state.prepStarted[id]; if (recipe.fixedTimes) delete recipe.fixedTimes[id];
    delete state.completed[id]; recipe.steps = recipe.steps.filter(step => step.id !== id);
  } else if (event.target.matches('.merge-step')) {
    const id = event.target.closest('.step-editor').dataset.step;
    const index = recipe.steps.findIndex(step => step.id === id);
    const first = recipe.steps[index], second = recipe.steps[index + 1];
    if (!first || !second) return;
    if (hasStarted(first.id) || hasStarted(second.id) || Number.isFinite(state.prepStarted[first.id]) || Number.isFinite(state.prepStarted[second.id])) { showError('Started actions cannot be merged.'); return; }
    let merged;
    try { merged = Schedule.mergeSteps(first, second); }
    catch (error) { showError(error.message); return; }
    if ((first.ovenC == null) !== (second.ovenC == null) && !confirm('Oven conflict checks will treat the whole merged action as oven time. Merge anyway?')) return;
    state.completed[first.id] = Boolean(state.completed[first.id] && state.completed[second.id]);
    delete state.completed[second.id];
    state.reminders = state.reminders.filter(reminder => reminder.recipeId !== recipe.id || reminder.stepId !== second.id);
    recipe.steps.splice(index, 2, merged);
    $('#edit-error').hidden = true;
  } else return;
  if (state.recipes.includes(recipe)) updatePhaseStatus(recipe, before);
  save(); render(); renderEditor();
});
function refreshRecipeReminders(recipe, fromStepId) {
  const steps = recipe.steps.filter(step => step.phase !== 'prep');
  const affected = new Set(steps.slice(steps.findIndex(step => step.id === fromStepId)).map(step => step.id));
  state.reminders = state.reminders.filter(reminder => reminder.recipeId !== recipe.id || !affected.has(reminder.stepId) || (reminder.snoozed && !state.completed[reminder.stepId] && !hasStarted(reminder.stepId)));
  const now = Date.now();
  for (const event of scheduledEvents()) {
    if (event.recipeId === recipe.id && affected.has(event.stepId) && !state.completed[event.stepId] && !hasStarted(event.stepId) && event.start <= now && !state.reminders.some(reminder => reminder.recipeId === recipe.id && reminder.stepId === event.stepId)) {
      state.reminders.push({ recipeId: recipe.id, stepId: event.stepId, dueAt: event.start, notified: false });
    }
  }
}
function preserveCompletedTimes(recipe) {
  const fixed = { ...(recipe.fixedTimes || {}) };
  for (const event of scheduledEvents()) {
    if (event.recipeId === recipe.id && state.completed[event.stepId]) fixed[event.stepId] = { start: event.start, end: event.end };
  }
  recipe.fixedTimes = fixed;
}
function preserveLegacySnoozes(recipe) {
  const events = scheduledEvents();
  for (const reminder of state.reminders) {
    if (reminder.recipeId !== recipe.id || reminder.snoozed !== undefined) continue;
    const event = events.find(item => item.recipeId === recipe.id && item.stepId === reminder.stepId);
    if (event && reminder.dueAt !== event.start) reminder.snoozed = true;
  }
}
function setActionStart(recipe, step, at) {
  if (!step || step.phase === 'prep') { showError('Choose a cook action to start.'); return false; }
  if (state.completed[step.id]) { showError('Uncheck the completed action before starting it again.'); return false; }
  if (blockedByWait(recipe.id, step.id)) { showError('Wait for the previous action’s timer before starting this action.'); return false; }
  if (!Number.isFinite(at) || at > Date.now()) { showError('Enter an actual start time that is not in the future.'); return false; }
  preserveLegacySnoozes(recipe);
  preserveCompletedTimes(recipe);
  if (recipe.steps.find(item => item.phase !== 'prep')?.id === step.id) recipe.actualStart = at;
  state.started[step.id] = at;
  refreshRecipeReminders(recipe, step.id);
  save(); render();
  return true;
}
function openStartEditor(recipe, step) {
  startingRecipeId = recipe.id;
  startingStepId = step.id;
  const scheduled = scheduledEvents().find(event => event.recipeId === recipe.id && event.stepId === step.id);
  $('#start-error').hidden = true;
  $('#start-planned').textContent = `${step.action} · Planned start: ${fmtDateTime(scheduled.plannedStart)}. Saving a start time does not start or change a timer.`;
  $('#start-time').value = localInput(hasStarted(step.id) ? state.started[step.id] : Date.now());
  $('#start-clear').hidden = !hasStarted(step.id);
  $('#start-dialog').showModal();
}
$('#start-form').addEventListener('submit', event => {
  event.preventDefault();
  const recipe = state.recipes.find(item => item.id === startingRecipeId);
  const step = recipe?.steps.find(item => item.id === startingStepId);
  if (recipe && setActionStart(recipe, step, new Date($('#start-time').value).getTime())) $('#start-dialog').close();
});
$('#start-now').addEventListener('click', () => {
  const recipe = state.recipes.find(item => item.id === startingRecipeId);
  const step = recipe?.steps.find(item => item.id === startingStepId);
  if (recipe && setActionStart(recipe, step, Date.now())) $('#start-dialog').close();
});
$('#start-clear').addEventListener('click', () => {
  const recipe = state.recipes.find(item => item.id === startingRecipeId);
  if (!recipe) return;
  const step = recipe.steps.find(item => item.id === startingStepId);
  if (!step) return;
  preserveLegacySnoozes(recipe);
  preserveCompletedTimes(recipe);
  delete state.started[step.id];
  if (recipe.steps.find(item => item.phase !== 'prep')?.id === step.id) delete recipe.actualStart;
  refreshRecipeReminders(recipe, step.id); save(); render(); $('#start-dialog').close();
});
function offerNextAction(recipe, step) {
  const next = recipe.steps.slice(recipe.steps.indexOf(step) + 1).find(item => !state.completed[item.id]);
  if (!next || hasStarted(next.id) || Number.isFinite(state.prepStarted[next.id])) return;
  const existing = state.reminders.find(item => item.recipeId === recipe.id && item.stepId === next.id);
  if (existing?.snoozed) return;
  if (existing) { existing.dueAt = Date.now(); existing.notified = true; }
  else state.reminders.push({ recipeId: recipe.id, stepId: next.id, dueAt: Date.now(), notified: true, offered: true });
}
function finishAction(recipe, step) {
  const alreadyCompleted = Boolean(state.completed[step.id]);
  const before = phaseStatus(recipe);
  state.completed[step.id] = true;
  const ids = new Set(linkedTimers(recipe, step).map(timer => timer.id));
  state.timers = state.timers.filter(timer => !ids.has(timer.id));
  state.reminders = state.reminders.filter(item => item.recipeId !== recipe.id || item.stepId !== step.id);
  updatePhaseStatus(recipe, before);
  if (!alreadyCompleted) offerNextAction(recipe, step);
  save(); render();
}
function requestCompletion(recipe, step) {
  if (blockedByWait(recipe.id, step.id)) return showError('Wait for the previous action’s timer before completing this action.');
  const legacy = state.timers.filter(timer => {
    const link = Schedule.timerLink(timer, state.recipes, state.meals);
    return link?.legacy && link.recipeId === recipe.id && link.stepId === step.id;
  });
  if (legacy.length && confirm('An older timer has the same name as this action. Link it to this action? Choose Cancel to leave it untouched.')) {
    for (const timer of legacy) { timer.recipeId = recipe.id; timer.stepId = step.id; }
    save();
  }
  const running = linkedTimers(recipe, step).filter(timer => timer.end > Date.now());
  if (running.length && !state.completed[step.id]) {
    finishingAction = { recipeId: recipe.id, stepId: step.id };
    $('#finish-context').textContent = `${step.action} · ${running.length === 1 ? 'A timer is' : `${running.length} timers are`} still running. Wait until ${fmtTime(Math.max(...running.map(timer => timer.end)))} or complete the action now?`;
    $('#finish-error').hidden = true;
    $('#finish-dialog').showModal();
  } else {
    finishAction(recipe, step);
    showNextReminder(reminderEvents());
  }
}
function completeAction(event) {
  const section = event.target.closest('.phase');
  const recipeId = (section || event.target.closest('.action-row, .next-action')).dataset.recipe;
  const recipe = state.recipes.find(item => item.id === recipeId);
  const step = recipe?.steps.find(item => item.id === event.target.dataset.step);
  if (!step) return;
  if (event.target.checked) {
    event.target.checked = false;
    requestCompletion(recipe, step);
  } else {
    const before = phaseStatus(recipe);
    delete state.completed[step.id];
    updatePhaseStatus(recipe, before);
    save(); render();
  }
}
function closeFinishDialog() {
  finishingAction = undefined;
  $('#finish-dialog').close();
}
$('#finish-cancel').addEventListener('click', closeFinishDialog);
$('#finish-dialog').addEventListener('cancel', event => { event.preventDefault(); closeFinishDialog(); });
$('#finish-now').addEventListener('click', () => {
  const recipe = state.recipes.find(item => item.id === finishingAction?.recipeId);
  const step = recipe?.steps.find(item => item.id === finishingAction.stepId);
  closeFinishDialog();
  if (step) { finishAction(recipe, step); showNextReminder(reminderEvents()); }
});
$('#finish-wait').addEventListener('click', () => {
  const recipe = state.recipes.find(item => item.id === finishingAction?.recipeId);
  const step = recipe?.steps.find(item => item.id === finishingAction.stepId);
  if (!step) return closeFinishDialog();
  const timers = linkedTimers(recipe, step);
  const running = timers.filter(timer => timer.end > Date.now()).sort((a, b) => b.end - a.end);
  if (!running.length) {
    closeFinishDialog(); finishAction(recipe, step); showNextReminder(reminderEvents()); return;
  }
  for (const timer of timers) delete timer.waitForCompletion;
  running[0].recipeId = recipe.id;
  running[0].stepId = step.id;
  running[0].waitForCompletion = true;
  save(); closeFinishDialog(); render();
});
function startStep(button) {
  const recipe = state.recipes.find(item => item.id === button.dataset.recipe);
  const step = recipe?.steps.find(item => item.id === button.dataset.step);
  if (step) {
    if (state.completed[step.id]) return showError('Uncheck the completed action before starting it again.');
    if (blockedByWait(recipe.id, step.id)) return showError('Wait for the previous action’s timer before starting this action.');
    const meal = state.meals.find(item => item.id === recipe.mealId);
    if (!Number.isFinite(Number(step.minutes)) || Number(step.minutes) < 0 || Number(step.minutes) > 10080) return showError('Timer duration must be between 0 and 10,080 minutes.');
    const now = Date.now();
    if (step.phase !== 'prep' && !hasStarted(step.id) && !setActionStart(recipe, step, now)) return;
    if (step.minutes > 0 && !addRecipeTimer(meal, recipe, step, now)) return;
    if (step.phase === 'prep' && !Number.isFinite(state.prepStarted[step.id])) state.prepStarted[step.id] = now;
    state.reminders = state.reminders.filter(reminder => reminder.recipeId !== recipe.id || reminder.stepId !== step.id);
    save(); render();
  }
}
$('#dishes').addEventListener('change', event => {
  if (event.target.matches('.complete')) completeAction(event);
});
$('#dishes').addEventListener('click', event => {
  const detailsSummary = event.target.closest('summary.dish-details-summary');
  if (detailsSummary) {
    event.preventDefault();
    const details = detailsSummary.closest('.dish-details');
    details.open = !details.open;
    if (details.open) expandedDishes.add(details.dataset.recipe); else expandedDishes.delete(details.dataset.recipe);
    return;
  }
  const summary = event.target.closest('summary.phase-heading');
  if (summary) {
    event.preventDefault();
    const section = summary.closest('.phase');
    section.open = !section.open;
    setCollapsed(section.dataset.recipe, section.dataset.phase, !section.open);
    save();
    return;
  }
  if (event.target.matches('.open-add')) openAdd();
  if (event.target.matches('.edit-recipe')) {
    const recipe = state.recipes.find(item => item.id === event.target.dataset.id);
    if (recipe) openEditor(recipe);
  }
  if (event.target.matches('.set-start')) {
    const recipe = state.recipes.find(item => item.id === event.target.dataset.id);
    const first = recipe?.steps.find(step => step.phase !== 'prep');
    if (first) openStartEditor(recipe, first);
  }
  if (event.target.matches('.edit-step-start')) {
    const recipe = state.recipes.find(item => item.id === event.target.dataset.recipe);
    const step = recipe?.steps.find(item => item.id === event.target.dataset.step);
    if (step) openStartEditor(recipe, step);
  }
  if (event.target.matches('.clear-prep-start')) {
    delete state.prepStarted[event.target.dataset.step];
    save(); render();
  }
  if (event.target.matches('.start-step')) {
    startStep(event.target);
  }
});
$('#actions').addEventListener('change', event => {
  if (event.target.matches('.complete')) completeAction(event);
});
$('#actions').addEventListener('click', event => {
  if (event.target.matches('.start-step')) startStep(event.target);
});
$('#timer-form').addEventListener('submit', event => {
  event.preventDefault(); const name = $('#timer-name').value.trim(), minutes = Number($('#timer-minutes').value);
  if (!name) return showError('Give the timer a name.');
  addTimer(name, minutes); $('#timer-name').value = '';
});
$('#timers').addEventListener('click', event => {
  const timer = state.timers.find(item => item.id === event.target.dataset.id);
  if (!timer) return;
  if (event.target.matches('.delete-timer')) {
    state.timers = state.timers.filter(item => item.id !== timer.id); save(); render();
  } else if (event.target.matches('.finish-timer')) {
    const link = Schedule.timerLink(timer, state.recipes, state.meals);
    if (!link) return;
    if (link.legacy && !confirm('This older timer matches the action by name. Complete that action and remove its linked timers?')) return;
    if (link.legacy) { timer.recipeId = link.recipeId; timer.stepId = link.stepId; save(); }
    const recipe = state.recipes.find(item => item.id === link.recipeId);
    const step = recipe?.steps.find(item => item.id === link.stepId);
    if (step) requestCompletion(recipe, step);
  }
});
$('#notifications').addEventListener('click', async () => {
  beep();
  if (!('Notification' in window)) return showError('This browser does not support desktop notifications. Keep this page open for timer sounds.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') showError('Desktop notifications are not enabled. Allow them in your browser settings if you want alerts.');
  else { $('#notifications').textContent = 'Alerts enabled'; }
});
function reminderEvents() {
  const events = scheduledEvents();
  for (const reminder of state.reminders) {
    if (!reminder.offered || events.some(item => item.recipeId === reminder.recipeId && item.stepId === reminder.stepId)) continue;
    const recipe = state.recipes.find(item => item.id === reminder.recipeId);
    const step = recipe?.steps.find(item => item.id === reminder.stepId && item.phase === 'prep');
    const meal = recipe && state.meals.find(item => item.id === recipe.mealId);
    if (step && meal) events.push({ recipeId: recipe.id, stepId: step.id, recipeName: recipe.name, mealName: meal.name, action: step.action, minutes: Number(step.minutes), start: reminder.dueAt });
  }
  return events;
}
function showNextReminder(events) {
  if (document.querySelector('dialog[open]')) return;
  const reminder = state.reminders.find(item => item.dueAt <= Date.now() && !blockedByWait(item.recipeId, item.stepId));
  if (!reminder) return;
  const event = events.find(item => item.recipeId === reminder.recipeId && item.stepId === reminder.stepId);
  if (!event) return;
  currentReminder = reminder;
  $('#action-title').textContent = 'Next action';
  $('#action-context').innerHTML = `<strong>${escapeHTML(event.mealName)} · ${escapeHTML(event.recipeName)}</strong> · ${event.minutes > 0 ? `${escapeHTML(duration(event.minutes))} timer` : 'No timer for this instant action'}`;
  $('#action-instructions').innerHTML = instructionHTML(event.action);
  $('#action-start-label').hidden = false;
  $('#action-start-label small').hidden = event.minutes <= 0;
  $('#action-start-time').value = '';
  $('#action-start').textContent = event.minutes > 0 ? 'Start timer' : 'Mark started';
  $('#action-error').hidden = true;
  $('#action-delay-minutes').value = '';
  $('#action-dialog').showModal();
}
function closeReminder() {
  currentReminder = undefined;
  $('#action-dialog').close();
  showNextReminder(reminderEvents());
}
function dismissReminder() {
  state.reminders = state.reminders.filter(item => item !== currentReminder);
  save(); closeReminder();
}
function delayReminder(minutes) {
  currentReminder.dueAt = Date.now() + minutes * 60000;
  currentReminder.notified = false;
  currentReminder.snoozed = true;
  save(); closeReminder();
}
$('#action-start').addEventListener('click', () => {
  const recipe = state.recipes.find(item => item.id === currentReminder.recipeId);
  const step = recipe?.steps.find(item => item.id === currentReminder.stepId);
  if (!step || state.completed[step.id]) return dismissReminder();
  if (blockedByWait(recipe.id, step.id)) return showError('Wait for the previous action’s timer before starting this action.');
  const input = $('#action-start-time').value;
  const at = input ? new Date(input).getTime() : Date.now();
  if (!Number.isFinite(at) || at > Date.now()) return showError('Enter an actual start time that is not in the future.');
  if (step.phase === 'prep') state.prepStarted[step.id] = at;
  else if (!setActionStart(recipe, step, at)) return;
  const meal = state.meals.find(item => item.id === recipe.mealId);
  if (step.minutes > 0 && !addRecipeTimer(meal, recipe, step, at)) return;
  save(); render(); dismissReminder();
});
$('#action-delay-five').addEventListener('click', () => delayReminder(5));
$('#action-delay-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('#action-delay-minutes');
  if (!input.reportValidity()) return;
  delayReminder(Number(input.value));
});
$('#action-cancel').addEventListener('click', dismissReminder);
$('#action-dialog').addEventListener('cancel', event => { event.preventDefault(); dismissReminder(); });
function tick() {
  const now = Date.now();
  let changed = false;
  for (const timer of state.timers) {
    if (!timer.notified && timer.end <= now) { timer.notified = true; changed = true; alertUser('Timer finished', timer.name); }
  }
  for (const timer of [...state.timers]) {
    if (!timer.waitForCompletion || timer.end > now) continue;
    const recipe = state.recipes.find(item => item.id === timer.recipeId);
    const step = recipe?.steps.find(item => item.id === timer.stepId);
    if (!step) continue;
    const running = linkedTimers(recipe, step).filter(item => item.end > now).sort((a, b) => b.end - a.end);
    if (running.length) {
      delete timer.waitForCompletion;
      running[0].recipeId = recipe.id; running[0].stepId = step.id; running[0].waitForCompletion = true;
      changed = true;
    } else finishAction(recipe, step);
  }
  const events = reminderEvents();
  const updated = Schedule.updateReminders(events, state.completed, state.reminders, lastTick, now, { ...state.started, ...state.prepStarted });
  state.reminders = updated.reminders;
  changed ||= updated.changed;
  for (const reminder of state.reminders) {
    if (!reminder.notified && reminder.dueAt <= now && !blockedByWait(reminder.recipeId, reminder.stepId)) {
      const item = events.find(event => event.recipeId === reminder.recipeId && event.stepId === reminder.stepId);
      reminder.notified = true; changed = true;
      alertUser(`Time for ${item.mealName} · ${item.recipeName}`, item.action);
    }
  }
  if (changed) save();
  lastTick = now;
  if (updated.actionDue) render(); else { updateBars(); renderTimers(); }
  const minute = Math.floor(now / 60000);
  if (minute !== forecastMinute) { forecastMinute = minute; refreshForecasts(now); }
  showNextReminder(events);
}
if ('Notification' in window && Notification.permission === 'granted') $('#notifications').textContent = 'Alerts enabled';
renderServings();
render();
setInterval(tick, 1000);
