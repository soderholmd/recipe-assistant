(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Schedule = factory();
})(typeof globalThis === 'object' ? globalThis : this, function () {
  const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  function instructionParts(text) {
    return [...sentenceSegmenter.segment(text)].map(item => item.segment.trim()).filter(Boolean);
  }
  function timerLink(timer, recipes, meals) {
    if (Object.hasOwn(timer, 'recipeId') || Object.hasOwn(timer, 'stepId')) {
      const recipe = recipes.find(item => item.id === timer.recipeId);
      return recipe?.steps.some(step => step.id === timer.stepId)
        ? { recipeId: recipe.id, stepId: timer.stepId, legacy: false } : null;
    }
    const structured = typeof timer.recipeTitle === 'string' && typeof timer.action === 'string';
    const matches = [];
    for (const recipe of recipes) {
      const meal = meals.find(item => item.id === recipe.mealId);
      if (!meal) continue;
      const title = `${meal.name} · ${recipe.name}`;
      for (const step of recipe.steps) {
        if (structured ? timer.recipeTitle === title && timer.action === step.action : timer.name === `${title}: ${step.action}`) {
          matches.push({ recipeId: recipe.id, stepId: step.id, legacy: !structured });
        }
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }
  function validPhaseOrder(steps) {
    let cooking = false;
    for (const step of steps) {
      const phase = step.phase || 'cook';
      if (phase !== 'prep' && phase !== 'cook') return false;
      if (phase === 'cook') cooking = true;
      else if (cooking) return false;
    }
    return true;
  }
  function mergeSteps(first, second) {
    if ((first.phase || 'cook') !== (second.phase || 'cook')) throw new Error('Prep and cook actions cannot be merged.');
    const firstOven = first.ovenC ?? null, secondOven = second.ovenC ?? null;
    if (firstOven !== null && secondOven !== null && firstOven !== secondOven) throw new Error('Actions with different oven temperatures cannot be merged.');
    const a = Number(first.minutes), b = Number(second.minutes);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || a + b > 10080) throw new Error('Combined duration must be between 0 and 10,080 minutes.');
    const minutes = Number((a + b).toPrecision(15));
    return { ...first, action: `${first.action}; ${second.action}`, minutes, ovenC: firstOven ?? secondOven };
  }
  function timingMismatch(recipe) {
    const total = recipe.sourceTotalMinutes;
    const cook = recipe.steps.filter(step => step.phase !== 'prep').reduce((sum, step) => sum + Number(step.minutes), 0);
    if (!Number.isFinite(total) || total < 0 || !Number.isFinite(cook)) return null;
    const difference = cook - total;
    return difference > 10 && difference > total * 0.2 ? { cook, total } : null;
  }
  function scheduleRecipe(recipe, serveAt, completed = {}, started = {}) {
    let end = new Date(serveAt).getTime() - Number(recipe.finishEarly || 0) * 60000;
    if (!Number.isFinite(end)) return [];
    const steps = [];
    for (let i = recipe.steps.length - 1; i >= 0; i--) {
      const step = recipe.steps[i];
      if (step.phase === 'prep') continue;
      const duration = Number(step.minutes);
      if (!Number.isFinite(duration) || duration < 0) throw new Error('Step durations must be non-negative numbers.');
      const start = end - duration * 60000;
      steps.unshift({ recipeId: recipe.id, recipeName: recipe.name, stepId: step.id, action: step.action, minutes: duration, ovenC: step.ovenC ?? null, start, end });
      end = start;
    }
    if (!steps.length) return steps;
    const actualStart = Number.isFinite(recipe.actualStart) ? recipe.actualStart : null;
    let offset = 0;
    return steps.map((step, index) => {
      const plannedStart = step.start, plannedEnd = step.end;
      const actual = Number.isFinite(started[step.stepId]) ? started[step.stepId] : index === 0 ? actualStart : null;
      const fixed = completed[step.stepId] && recipe.fixedTimes?.[step.stepId];
      if (actual !== null) {
        step.start = actual;
        step.end = actual + step.minutes * 60000;
        offset = actual - plannedStart;
      } else if (fixed) {
        step.start = fixed.start;
        step.end = fixed.end;
      } else {
        step.start += offset;
        step.end += offset;
      }
      return { ...step, plannedStart, plannedEnd };
    });
  }
  function recipeOverview(recipe, serveAt, completed = {}, started = {}, prepStarted = {}, now = Date.now()) {
    const steps = recipe.steps;
    const prep = steps.filter(step => step.phase === 'prep');
    const cook = steps.filter(step => step.phase !== 'prep');
    const events = scheduleRecipe(recipe, serveAt, completed, started);
    const isComplete = step => Boolean(completed[step.id]);
    const cookStarted = id => Number.isFinite(started[id]) || (cook[0]?.id === id && Number.isFinite(recipe.actualStart));
    const isStarted = step => step.phase === 'prep' ? Number.isFinite(prepStarted[step.id]) : cookStarted(step.id);
    const done = steps.length > 0 && steps.every(isComplete);
    const cooking = Number.isFinite(recipe.actualStart) || cook.some(step => isComplete(step) || isStarted(step));
    const prepping = prep.some(step => isComplete(step) || isStarted(step));
    const status = done ? 'Completed' : cooking ? 'Cooking' : prepping ? 'Prepping' : 'Not started';
    const pendingPrep = prep.filter(step => !isComplete(step));
    let next;
    if (!done && !cooking && pendingPrep.length) {
      next = pendingPrep.find(step => !isStarted(step)) || pendingPrep[0];
    } else if (!done) {
      next = cook.find(step => !isComplete(step) && !isStarted(step)) || cook.find(step => !isComplete(step) && isStarted(step)) || pendingPrep[0];
    }
    const nextEvent = next?.phase === 'prep' ? null : events.find(event => event.stepId === next?.id);
    const overdue = events.find(event => !completed[event.stepId] && !cookStarted(event.stepId) && event.start < now);
    const projected = overdue ? scheduleRecipe(recipe, serveAt, completed, { ...started, [overdue.stepId]: now }) : events;
    const last = projected.at(-1);
    const lastStarted = last && cookStarted(last.stepId);
    const runningLate = Boolean(lastStarted && !completed[last.stepId] && last.end < now);
    const finish = !done && last ? runningLate ? now : last.end : null;
    return {
      status,
      next: next ? { step: next, started: isStarted(next), event: nextEvent || null } : null,
      finish,
      variance: finish === null ? null : finish - last.plannedEnd,
      overdue: Boolean(overdue),
      runningLate
    };
  }
  function servingForecast(recipes, serveAt, completed = {}, started = {}, prepStarted = {}, now = Date.now()) {
    if (!recipes.length) return { status: 'empty', finish: null };
    const pending = recipes.map(recipe => ({
      recipe,
      overview: recipeOverview(recipe, serveAt, completed, started, prepStarted, now)
    })).filter(item => item.overview.status !== 'Completed');
    if (!pending.length) return { status: 'ready', finish: null };
    if (pending.some(({ recipe, overview }) => overview.finish === null ||
      !recipe.steps.some(step => step.phase !== 'prep' && !completed[step.id]))) {
      return { status: 'unscheduled', finish: null };
    }
    return {
      status: 'estimated',
      finish: Math.max(...pending.map(item => item.overview.finish)),
      overdue: pending.some(item => item.overview.overdue),
      runningLate: pending.some(item => item.overview.runningLate)
    };
  }
  function schedule(recipes, serveAt) {
    return recipes.flatMap(recipe => scheduleRecipe(recipe, serveAt)).sort((a, b) => a.start - b.start);
  }
  function migratePlan(plan) {
    const meals = Array.isArray(plan.meals) && plan.meals.length
      ? plan.meals
      : [{ id: 'main', name: 'Main', serveAt: plan.serveAt }];
    const recipes = plan.recipes.map(recipe => ({ ...recipe, mealId: recipe.mealId || meals[0].id }));
    return { ...plan, meals, recipes };
  }
  function scheduleMeals(recipes, meals, completed = {}, started = {}) {
    const byId = new Map(meals.map(meal => [meal.id, meal]));
    return recipes.flatMap(recipe => {
      const meal = byId.get(recipe.mealId);
      if (!meal) throw new Error(`No serving time found for ${recipe.name}.`);
      return scheduleRecipe(recipe, meal.serveAt, completed, started).map(step => ({ ...step, mealId: meal.id, mealName: meal.name }));
    }).sort((a, b) => a.start - b.start);
  }
  function updateReminders(events, completed, reminders, lastTick, now, started = {}) {
    const active = reminders.filter(reminder => !completed[reminder.stepId] && !Number.isFinite(started[reminder.stepId]) && events.some(event => event.recipeId === reminder.recipeId && event.stepId === reminder.stepId));
    let changed = active.length !== reminders.length;
    let actionDue = false;
    for (const event of events) {
      if (!completed[event.stepId] && !Number.isFinite(started[event.stepId]) && event.start > lastTick && event.start <= now && !active.some(reminder => reminder.recipeId === event.recipeId && reminder.stepId === event.stepId)) {
        active.push({ recipeId: event.recipeId, stepId: event.stepId, dueAt: event.start, notified: false });
        changed = true; actionDue = true;
      }
    }
    active.sort((a, b) => a.dueAt - b.dueAt);
    return { reminders: active, changed, actionDue };
  }
  function ovenConflicts(events) {
    const ovenSteps = events.filter(event => typeof event.ovenC === 'number' && Number.isFinite(event.ovenC) && event.end > event.start);
    const conflicts = [];
    for (let i = 0; i < ovenSteps.length; i++) {
      for (let j = i + 1; j < ovenSteps.length; j++) {
        const a = ovenSteps[i], b = ovenSteps[j];
        const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end);
        if (a.recipeId !== b.recipeId && a.ovenC !== b.ovenC && start < end) conflicts.push({ a, b, start, end });
      }
    }
    return conflicts.sort((a, b) => a.start - b.start);
  }
  return { schedule, scheduleRecipe, scheduleMeals, migratePlan, validPhaseOrder, ovenConflicts, updateReminders, mergeSteps, timingMismatch, recipeOverview, servingForecast, instructionParts, timerLink };
});
