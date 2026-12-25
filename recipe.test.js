const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { schedule, scheduleRecipe, scheduleMeals, migratePlan, validPhaseOrder, ovenConflicts, updateReminders, mergeSteps, timingMismatch, recipeOverview, servingForecast, instructionParts, timerLink } = require('./public/schedule');
const { createServer, publicIPv4, lookupPublicIPv4, pageText, interpret, readPhoto, sourceTotalMinutes } = require('./server');

test('loads an optional local environment file without overriding existing variables', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-env-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'RECIPE_TEST_FILE=from-file\nRECIPE_TEST_EXISTING=from-file\n');
  const script = `const { loadLocalEnv } = require(${JSON.stringify(path.join(__dirname, 'server.js'))});
    loadLocalEnv(${JSON.stringify(path.join(dir, 'missing'))});
    loadLocalEnv(${JSON.stringify(file)});
    console.log(JSON.stringify([process.env.RECIPE_TEST_FILE, process.env.RECIPE_TEST_EXISTING]));`;
  const env = { ...process.env, RECIPE_TEST_EXISTING: 'from-shell' };
  delete env.RECIPE_TEST_FILE;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['from-file', 'from-shell']);
});
test('links timers by identity or unique legacy metadata without guessing ambiguous names', () => {
  const meals = [{ id: 'm', name: 'Main' }];
  const recipes = [{ id: 'r', mealId: 'm', name: 'Ham', steps: [{ id: 's', action: 'Glaze' }] }];
  assert.deepEqual(timerLink({ recipeId: 'r', stepId: 's', name: 'old name' }, recipes, meals), { recipeId: 'r', stepId: 's', legacy: false });
  assert.equal(timerLink({ recipeId: 'missing', stepId: 's', name: 'Main · Ham: Glaze' }, recipes, meals), null);
  assert.deepEqual(timerLink({ recipeTitle: 'Main · Ham', action: 'Glaze' }, recipes, meals), { recipeId: 'r', stepId: 's', legacy: false });
  assert.deepEqual(timerLink({ name: 'Main · Ham: Glaze' }, recipes, meals), { recipeId: 'r', stepId: 's', legacy: true });
  assert.equal(timerLink({ name: 'Bread' }, recipes, meals), null);
  recipes[0].steps.push({ id: 's2', action: 'Glaze' });
  assert.equal(timerLink({ name: 'Main · Ham: Glaze' }, recipes, meals), null);
  assert.equal(timerLink({ recipeTitle: 'Main · Ham', action: 'Glaze' }, recipes, meals), null);
});
test('splits long instructions into readable sentences without changing measurements', () => {
  const text = 'Mix 2.5 tbsp. oil. Roast for 40 minutes. If desired, rest for 10 minutes.';
  const parts = instructionParts(text);
  assert.deepEqual(parts, ['Mix 2.5 tbsp. oil.', 'Roast for 40 minutes.', 'If desired, rest for 10 minutes.']);
  assert.equal(parts.join(' '), text);
  assert.deepEqual(instructionParts('Stir well.'), ['Stir well.']);
});
test('schedules sequential actions backwards across days, including early-ready dishes', () => {
  const serve = '2026-12-25T15:00:00Z';
  const result = scheduleRecipe({ id: 'a', name: 'Dessert', finishEarly: 60, steps: [
    { id: 'a1', action: 'Chill', minutes: 1440 },
    { id: 'a2', action: 'Finish', minutes: 30 }
  ] }, serve);
  assert.equal(new Date(result[0].start).toISOString(), '2026-12-24T13:30:00.000Z');
  assert.equal(new Date(result[1].start).toISOString(), '2026-12-25T13:30:00.000Z');
  assert.equal(new Date(result[1].end).toISOString(), '2026-12-25T14:00:00.000Z');
});
test('shifts remaining actions and forecast from the actual dish start', () => {
  const serveAt = '2026-12-25T15:00:00Z';
  const recipe = { id: 'a', name: 'Roast', steps: [
    { id: '1', action: 'Start', minutes: 30, ovenC: 180 },
    { id: '2', action: 'Glaze', minutes: 30, ovenC: 180 },
    { id: '3', action: 'Rest', minutes: 10 }
  ] };
  const planned = scheduleRecipe(recipe, serveAt);
  const at = planned[0].start + 15 * 60000;
  const shifted = scheduleRecipe({ ...recipe, actualStart: at }, serveAt);
  assert.equal(shifted[0].plannedStart, planned[0].start);
  assert.equal(shifted[0].start, at);
  assert.equal(shifted[1].start, planned[1].start + 15 * 60000);
  assert.equal(shifted[2].end, planned[2].end + 15 * 60000);
  const early = scheduleRecipe({ ...recipe, actualStart: planned[0].start - 5 * 60000 }, serveAt);
  assert.equal(early[2].end, planned[2].end - 5 * 60000);
});
test('cascades actual delays from later actions without counting earlier delays twice', () => {
  const serveAt = '2026-12-25T15:00:00Z';
  const recipe = { id: 'a', name: 'Roast', steps: [
    { id: '1', action: 'Start', minutes: 20 },
    { id: '2', action: 'Glaze', minutes: 20 },
    { id: '3', action: 'Rest', minutes: 10 }
  ] };
  const plan = scheduleRecipe(recipe, serveAt);
  const firstAt = plan[0].start + 10 * 60000;
  const first = scheduleRecipe({ ...recipe, actualStart: firstAt }, serveAt, {}, { '1': firstAt });
  assert.equal(first[1].start, plan[1].start + 10 * 60000);
  const secondAt = first[1].start + 7 * 60000;
  const second = scheduleRecipe({ ...recipe, actualStart: firstAt }, serveAt, {}, { '1': firstAt, '2': secondAt });
  assert.equal(second[0].start, firstAt);
  assert.equal(second[1].start, secondAt);
  assert.equal(second[2].start, plan[2].start + 17 * 60000);
  assert.equal(second[2].end, plan[2].end + 17 * 60000);
  const corrected = scheduleRecipe({ ...recipe, actualStart: firstAt }, serveAt, {}, { '1': firstAt, '2': plan[1].start + 5 * 60000 });
  assert.equal(corrected[2].start, plan[2].start + 5 * 60000);
});
test('a later recorded start remains authoritative when an earlier start is corrected', () => {
  const recipe = { id: 'a', steps: [{ id: '1', minutes: 10 }, { id: '2', minutes: 10 }, { id: '3', minutes: 10 }] };
  const plan = scheduleRecipe(recipe, '2026-12-25T15:00:00Z');
  const result = scheduleRecipe(recipe, '2026-12-25T15:00:00Z', {}, {
    '1': plan[0].start + 20 * 60000,
    '2': plan[1].start + 5 * 60000
  });
  assert.equal(result[1].start, plan[1].start + 5 * 60000);
  assert.equal(result[2].start, plan[2].start + 5 * 60000);
});
test('a late instantaneous action shifts following actions without creating another reminder for itself', () => {
  const recipe = { id: 'a', steps: [{ id: '1', minutes: 0 }, { id: '2', minutes: 10 }] };
  const plan = scheduleRecipe(recipe, '2026-12-25T15:00:00Z');
  const actual = plan[0].start + 5 * 60000;
  const result = scheduleRecipe(recipe, '2026-12-25T15:00:00Z', {}, { '1': actual });
  assert.equal(result[0].start, actual);
  assert.equal(result[0].end, actual);
  assert.equal(result[1].start, plan[1].start + 5 * 60000);
  assert.deepEqual(updateReminders(result, {}, [], plan[0].start - 1, actual, { '1': actual }).reminders.map(item => item.stepId), ['2']);
});
test('keeps already-started and completed actions fixed when the dish start is corrected', () => {
  const serveAt = '2026-12-25T15:00:00Z';
  const recipe = { id: 'a', name: 'Roast', steps: [
    { id: '1', action: 'Start', minutes: 20 },
    { id: '2', action: 'Glaze', minutes: 20 },
    { id: '3', action: 'Rest', minutes: 10 }
  ] };
  const planned = scheduleRecipe(recipe, serveAt);
  recipe.actualStart = planned[0].start + 10 * 60000;
  recipe.fixedTimes = { '2': { start: planned[1].start, end: planned[1].end } };
  const startedAt = planned[2].start + 5 * 60000;
  const result = scheduleRecipe(recipe, serveAt, { '2': true }, { '3': startedAt });
  assert.equal(result[1].start, planned[1].start);
  assert.equal(result[1].end, planned[1].end);
  assert.equal(result[2].start, startedAt);
  assert.equal(result[2].end, startedAt + 10 * 60000);
});
test('shifted dishes update oven conflicts without moving other dishes', () => {
  const meals = [{ id: 'm', name: 'Main', serveAt: '2026-12-25T15:00:00Z' }];
  const recipes = [
    { id: 'a', name: 'First', mealId: 'm', finishEarly: 30, steps: [{ id: '1', action: 'Bake', minutes: 30, ovenC: 180 }] },
    { id: 'b', name: 'Second', mealId: 'm', steps: [{ id: '2', action: 'Bake', minutes: 30, ovenC: 200 }] }
  ];
  const initial = scheduleMeals(recipes, meals);
  assert.equal(ovenConflicts(initial).length, 0);
  recipes[0].actualStart = initial[0].start + 15 * 60000;
  const shifted = scheduleMeals(recipes, meals);
  assert.equal(ovenConflicts(shifted).length, 1);
  assert.equal(shifted.find(step => step.stepId === '2').start, initial.find(step => step.stepId === '2').start);
});
test('merges dishes chronologically and permits instant actions', () => {
  const result = schedule([
    { id: 'a', name: 'A', steps: [{ id: '1', action: 'A', minutes: 0 }] },
    { id: 'b', name: 'B', steps: [{ id: '2', action: 'B', minutes: 20 }] }
  ], '2026-12-25T15:00:00Z');
  assert.deepEqual(result.map(event => event.stepId), ['2', '1']);
  assert.equal(result[1].start, result[1].end);
});
test('merges actions without shortening the scheduled time or losing oven temperature', () => {
  const first = { id: 'a', action: 'Glaze ham', minutes: 1, phase: 'cook', ovenC: null };
  const second = { id: 'b', action: 'Bake', minutes: 14, phase: 'cook', ovenC: 185 };
  const merged = mergeSteps(first, second);
  assert.deepEqual(merged, { id: 'a', action: 'Glaze ham; Bake', minutes: 15, phase: 'cook', ovenC: 185 });
  const original = scheduleRecipe({ steps: [first, second] }, '2026-12-25T15:00:00Z');
  const grouped = scheduleRecipe({ steps: [merged] }, '2026-12-25T15:00:00Z');
  assert.equal(grouped[0].start, original[0].start);
  assert.equal(grouped[0].end, original[1].end);
  assert.equal(mergeSteps({ ...first, minutes: 0.1 }, { ...second, minutes: 0.2 }).minutes, 0.3);
});
test('rejects merges across phases or different oven temperatures', () => {
  const first = { action: 'Bake', minutes: 10, phase: 'cook', ovenC: 180 };
  assert.throws(() => mergeSteps(first, { ...first, phase: 'prep' }), /Prep and cook/);
  assert.throws(() => mergeSteps(first, { ...first, ovenC: 200 }), /different oven temperatures/);
  assert.throws(() => mergeSteps(first, { ...first, minutes: 10080 }), /Combined duration/);
});
test('queues simultaneous actions once and preserves snoozed reminders', () => {
  const events = [{ recipeId: 'a', stepId: '1', start: 100 }, { recipeId: 'b', stepId: '2', start: 100 }];
  const first = updateReminders(events, {}, [], 99, 100);
  assert.equal(first.actionDue, true);
  assert.deepEqual(first.reminders.map(item => item.stepId), ['1', '2']);
  first.reminders[0].dueAt = 300;
  const next = updateReminders(events, {}, first.reminders, 99, 100);
  assert.equal(next.changed, false);
  assert.equal(next.reminders.find(item => item.stepId === '1').dueAt, 300);
  assert.equal(next.reminders.length, 2);
});
test('removes reminders for completed, deleted, or unscheduled actions', () => {
  const events = [{ recipeId: 'a', stepId: '1', start: 100 }, { recipeId: 'b', stepId: '2', start: 100 }];
  const reminders = [{ recipeId: 'a', stepId: '1', dueAt: 300 }, { recipeId: 'b', stepId: '2', dueAt: 300 }, { recipeId: 'c', stepId: '3', dueAt: 300 }];
  const result = updateReminders(events, { '1': true }, reminders, 100, 200);
  assert.equal(result.changed, true);
  assert.deepEqual(result.reminders.map(item => item.stepId), ['2']);
});
test('started actions do not create or retain reminders', () => {
  const events = [{ recipeId: 'a', stepId: '1', start: 100 }];
  const reminders = [{ recipeId: 'a', stepId: '1', dueAt: 300 }];
  const result = updateReminders(events, {}, reminders, 99, 100, { '1': 90 });
  assert.deepEqual(result.reminders, []);
  assert.equal(result.actionDue, false);
});
test('migrates a single serving and keeps existing recipes, checks and timers', () => {
  const legacy = { serveAt: '2026-12-25T15:00:00Z', recipes: [{ id: 'a', name: 'Roast', steps: [{ id: 's', minutes: 60 }] }], completed: { s: true }, timers: [{ id: 't' }] };
  const migrated = migratePlan(legacy);
  assert.deepEqual(migrated.meals, [{ id: 'main', name: 'Main', serveAt: legacy.serveAt }]);
  assert.equal(migrated.recipes[0].mealId, 'main');
  assert.deepEqual(migrated.completed, legacy.completed);
  assert.deepEqual(migrated.timers, legacy.timers);
  assert.equal(new Date(scheduleMeals(migrated.recipes, migrated.meals)[0].start).toISOString(), '2026-12-25T14:00:00.000Z');
});
test('merges multiple serving times and detects oven overlaps across servings', () => {
  const meals = [{ id: 'main', name: 'Main', serveAt: '2026-12-25T15:00:00Z' }, { id: 'snack', name: 'Snacks', serveAt: '2026-12-25T13:00:00Z' }, { id: 'dessert', name: 'Dessert', serveAt: '2026-12-25T16:00:00Z' }];
  const recipes = [
    { id: 'a', name: 'Roast', mealId: 'main', steps: [{ id: 'a1', action: 'Roast', minutes: 150, ovenC: 180 }] },
    { id: 'b', name: 'Bites', mealId: 'snack', steps: [{ id: 'b1', action: 'Bake', minutes: 30, ovenC: 200 }] },
    { id: 'c', name: 'Pudding', mealId: 'dessert', finishEarly: 15, steps: [{ id: 'c1', action: 'Chill', minutes: 60 }] }
  ];
  const events = scheduleMeals(recipes, meals);
  assert.deepEqual(events.map(event => [event.recipeName, event.mealName, new Date(event.start).toISOString()]), [
    ['Roast', 'Main', '2026-12-25T12:30:00.000Z'],
    ['Bites', 'Snacks', '2026-12-25T12:30:00.000Z'],
    ['Pudding', 'Dessert', '2026-12-25T14:45:00.000Z']
  ]);
  assert.equal(ovenConflicts(events).length, 1);
  const reassigned = scheduleMeals([{ ...recipes[0], mealId: 'dessert' }], meals);
  assert.equal(new Date(reassigned[0].start).toISOString(), '2026-12-25T13:30:00.000Z');
  const moved = scheduleMeals([recipes[0]], meals.map(meal => meal.id === 'main' ? { ...meal, serveAt: '2026-12-25T16:00:00Z' } : meal));
  assert.equal(new Date(moved[0].start).toISOString(), '2026-12-25T13:30:00.000Z');
  assert.throws(() => scheduleMeals([{ ...recipes[0], mealId: 'missing' }], meals), /No serving time found/);
});
test('rejects invalid durations', () => {
  assert.throws(() => scheduleRecipe({ steps: [{ minutes: -1 }] }, '2026-12-25T15:00:00Z'));
});
test('only flags substantial differences from approximate source totals', () => {
  const recipe = { sourceTotalMinutes: 120, steps: [{ minutes: 126, phase: 'cook' }, { minutes: 60, phase: 'prep' }] };
  assert.equal(timingMismatch(recipe), null);
  recipe.steps[0].minutes = 144;
  assert.equal(timingMismatch(recipe), null);
  recipe.steps[0].minutes = 145;
  assert.deepEqual(timingMismatch(recipe), { cook: 145, total: 120 });
  assert.equal(scheduleRecipe(recipe, '2026-12-25T15:00:00Z')[0].minutes, 145);
  recipe.sourceTotalMinutes = 20;
  recipe.steps[0].minutes = 30;
  assert.equal(timingMismatch(recipe), null);
  recipe.steps[0].minutes = 31;
  assert.deepEqual(timingMismatch(recipe), { cook: 31, total: 20 });
  recipe.sourceTotalMinutes = 105;
  recipe.steps[0].minutes = 186;
  assert.deepEqual(timingMismatch(recipe), { cook: 186, total: 105 });
  delete recipe.sourceTotalMinutes;
  assert.equal(timingMismatch(recipe), null);
});
test('dish overview reflects progress, next actions and projected delay without changing the schedule', () => {
  const serveAt = '2030-12-25T15:00:00Z';
  const recipe = { id: 'a', steps: [
    { id: 'p', action: 'Chop', minutes: 10, phase: 'prep' },
    { id: 'c1', action: 'Roast', minutes: 30, phase: 'cook' },
    { id: 'c2', action: 'Rest', minutes: 60, phase: 'cook' }
  ] };
  const planned = scheduleRecipe(recipe, serveAt);
  const before = Date.parse('2030-12-25T12:00:00Z');
  let overview = recipeOverview(recipe, serveAt, {}, {}, {}, before);
  assert.equal(overview.status, 'Not started');
  assert.equal(overview.next.step.id, 'p');
  assert.equal(overview.finish, Date.parse(serveAt));
  assert.equal(overview.variance, 0);
  overview = recipeOverview(recipe, serveAt, {}, {}, { p: before }, before);
  assert.equal(overview.status, 'Prepping');
  assert.equal(overview.next.started, true);
  overview = recipeOverview(recipe, serveAt, { p: true }, {}, {}, before);
  assert.equal(overview.status, 'Prepping');
  assert.equal(overview.next.step.id, 'c1');
  const started = { c1: planned[0].start + 15 * 60000 };
  overview = recipeOverview(recipe, serveAt, { p: true }, started, {}, started.c1);
  assert.equal(overview.status, 'Cooking');
  assert.equal(overview.next.step.id, 'c2');
  assert.equal(overview.variance, 15 * 60000);
  const legacy = recipeOverview({ ...recipe, actualStart: started.c1 }, serveAt, { p: true }, {}, {}, started.c1);
  assert.equal(legacy.next.step.id, 'c2');
  assert.equal(legacy.variance, 15 * 60000);
  assert.equal(legacy.overdue, false);
  const now = planned[1].start + 30 * 60000;
  const projected = recipeOverview(recipe, serveAt, { p: true }, started, {}, now);
  assert.equal(projected.overdue, true);
  assert.equal(projected.finish, Date.parse(serveAt) + 30 * 60000);
  assert.equal(projected.variance, 30 * 60000);
  assert.deepEqual(started, { c1: planned[0].start + 15 * 60000 });
  assert.equal(scheduleRecipe(recipe, serveAt, {}, started).at(-1).end, Date.parse(serveAt) + 15 * 60000);
  const lastStarted = { ...started, c2: planned[1].start + 15 * 60000 };
  const lastLate = recipeOverview(recipe, serveAt, { p: true, c1: true }, lastStarted, {}, Date.parse(serveAt) + 25 * 60000);
  assert.equal(lastLate.runningLate, true);
  assert.equal(lastLate.finish, Date.parse(serveAt) + 25 * 60000);
  assert.equal(lastLate.variance, 25 * 60000);
  overview = recipeOverview(recipe, serveAt, { p: true, c1: true, c2: true }, started, {}, now);
  assert.equal(overview.status, 'Completed');
  assert.equal(overview.next, null);
  assert.equal(overview.overdue, false);
  assert.equal(overview.finish, null);
  assert.equal(overview.variance, null);
});
test('prep-only and empty dishes do not invent a scheduled finish', () => {
  const prep = { steps: [{ id: 'p', action: 'Mix', phase: 'prep', minutes: 10 }] };
  const overview = recipeOverview(prep, '2030-12-25T15:00:00Z', {}, {}, {}, 0);
  assert.equal(overview.status, 'Not started');
  assert.equal(overview.finish, null);
  assert.equal(overview.variance, null);
  assert.equal(recipeOverview({ steps: [] }, '2030-12-25T15:00:00Z', {}, {}, {}, 0).status, 'Not started');
});
test('serving forecast uses the latest unfinished dish and updates for delays', () => {
  const serveAt = '2030-12-25T15:00:00Z';
  const recipes = [
    { id: 'a', finishEarly: 30, steps: [{ id: 'a1', action: 'Bake', phase: 'cook', minutes: 60 }] },
    { id: 'b', steps: [{ id: 'b1', action: 'Cook', phase: 'cook', minutes: 30 }] }
  ];
  const before = Date.parse('2030-12-25T12:00:00Z');
  assert.equal(servingForecast(recipes, serveAt, {}, {}, {}, before).finish, Date.parse(serveAt));
  const now = Date.parse('2030-12-25T14:40:00Z');
  const actual = { b1: now };
  const forecast = servingForecast(recipes, serveAt, { a1: true }, actual, {}, now);
  assert.equal(forecast.status, 'estimated');
  assert.equal(forecast.finish, Date.parse('2030-12-25T15:10:00Z'));
  assert.deepEqual(actual, { b1: now });
  assert.equal(servingForecast(recipes, serveAt, { a1: true, b1: true }, {}, {}, now).status, 'ready');
  assert.equal(servingForecast([], serveAt, {}, {}, {}, now).status, 'empty');
});
test('serving forecast does not claim a finish when remaining prep is unscheduled', () => {
  const serveAt = '2030-12-25T15:00:00Z';
  const prep = { steps: [{ id: 'p', action: 'Mix', phase: 'prep', minutes: 10 }] };
  const scheduled = { steps: [{ id: 'c', action: 'Cook', phase: 'cook', minutes: 30 }] };
  assert.equal(servingForecast([prep, scheduled], serveAt, {}, {}, {}, 0).status, 'unscheduled');
  const mixed = { steps: [...prep.steps, ...scheduled.steps] };
  assert.equal(servingForecast([mixed], serveAt, { c: true }, {}, {}, 0).status, 'unscheduled');
  assert.equal(servingForecast([mixed], serveAt, { p: true }, {}, {}, 0).status, 'estimated');
});
test('excludes advance prep from the cooking schedule, including prep-only dishes', () => {
  const recipe = { id: 'a', name: 'Roast', steps: [
    { id: 'p', action: 'Chop', minutes: 40, phase: 'prep' },
    { id: 'c', action: 'Cook', minutes: 60, phase: 'cook' }
  ] };
  const result = scheduleRecipe(recipe, '2026-12-25T15:00:00Z');
  assert.deepEqual(result.map(step => step.stepId), ['c']);
  assert.equal(new Date(result[0].start).toISOString(), '2026-12-25T14:00:00.000Z');
  assert.deepEqual(scheduleRecipe({ ...recipe, steps: recipe.steps.slice(0, 1) }, '2026-12-25T15:00:00Z'), []);
});
test('phase ordering treats existing steps as cook and rejects prep after cooking', () => {
  assert.equal(validPhaseOrder([{ phase: 'prep' }, {}, { phase: 'cook' }]), true);
  assert.equal(validPhaseOrder([{}, { phase: 'prep' }]), false);
  assert.equal(validPhaseOrder([{ phase: 'invalid' }]), false);
});
test('flags different oven temperatures only during overlapping scheduled oven periods', () => {
  const serve = '2026-12-25T15:00:00Z';
  const recipes = [
    { id: 'a', name: 'Roast', steps: [{ id: 'a1', action: 'Roast', minutes: 60, ovenC: 180 }] },
    { id: 'b', name: 'Potatoes', steps: [{ id: 'b1', action: 'Bake', minutes: 30, ovenC: 200 }] },
    { id: 'c', name: 'Carrots', steps: [{ id: 'c1', action: 'Bake', minutes: 30, ovenC: 180 }] },
    { id: 'd', name: 'Sauce', steps: [{ id: 'd1', action: 'Simmer', minutes: 30 }] },
    { id: 'e', name: 'Advance', steps: [{ id: 'e1', action: 'Prep', minutes: 60, ovenC: 220, phase: 'prep' }] },
    { id: 'f', name: 'Instant', steps: [{ id: 'f1', action: 'Remove', minutes: 0, ovenC: 220 }] }
  ];
  const conflicts = ovenConflicts(schedule(recipes, serve));
  assert.equal(conflicts.length, 2);
  assert.deepEqual(conflicts.map(c => [c.a.recipeName, c.b.recipeName]), [['Roast', 'Potatoes'], ['Potatoes', 'Carrots']]);
  assert.equal(new Date(conflicts[0].start).toISOString(), '2026-12-25T14:30:00.000Z');
  assert.equal(new Date(conflicts[0].end).toISOString(), '2026-12-25T15:00:00.000Z');
});
test('does not flag oven periods that only touch at their boundaries', () => {
  const recipes = [
    { id: 'a', name: 'First', finishEarly: 30, steps: [{ id: 'a1', action: 'Bake', minutes: 30, ovenC: 180 }] },
    { id: 'b', name: 'Second', steps: [{ id: 'b1', action: 'Bake', minutes: 30, ovenC: 200 }] }
  ];
  assert.deepEqual(ovenConflicts(schedule(recipes, '2026-12-25T15:00:00Z')), []);
});
test('recipe interpretation preserves phases and rejects invalid phase order', async t => {
  for (const [key, value] of Object.entries({ AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com', AZURE_OPENAI_API_KEY: 'test', AZURE_OPENAI_DEPLOYMENT: 'test' })) {
    const previous = process.env[key];
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    process.env[key] = value;
  }
  const result = { name: 'Soup', reviewWarning: '  Method and total time conflict.  ', steps: [{ action: 'Chop', minutes: 10, phase: 'prep', ovenC: null }, { action: 'Cook', minutes: 20, phase: 'cook', ovenC: 180 }] };
  let request;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) };
  });
  const parsed = await interpret('recipe');
  assert.match(request.messages[0].content, /Group consecutive instructions performed together/);
  assert.match(request.messages[0].content, /never group across a timed wait/);
  assert.match(request.messages[1].content, /reviewWarning/);
  assert.match(request.messages[1].content, /120 minutes versus 126 minutes/);
  assert.match(request.messages[1].content, /take explicit step timings as authoritative/);
  assert.equal(parsed.reviewWarning, 'Method and total time conflict.');
  assert.deepEqual(parsed.steps.map(step => step.phase), ['prep', 'cook']);
  assert.deepEqual(parsed.steps.map(step => step.ovenC), [null, 180]);
  assert.equal(parsed.sourceTotalMinutes, null);
  const structured = JSON.stringify([{ '@type': 'Recipe', name: 'Soup', totalTime: 'PT1H45M' }]);
  assert.equal((await interpret(structured)).sourceTotalMinutes, 105);
  result.reviewWarning = '';
  assert.equal((await interpret('recipe')).reviewWarning, '');
  delete result.reviewWarning;
  await assert.rejects(interpret('recipe'), /valid recipe review warning/);
  result.reviewWarning = 'x'.repeat(501);
  await assert.rejects(interpret('recipe'), /valid recipe review warning/);
  result.reviewWarning = '';
  result.steps[1].ovenC = 600;
  await assert.rejects(interpret('recipe'), /invalid recipe steps/);
  result.steps[1].ovenC = 180;
  result.steps.reverse();
  await assert.rejects(interpret('recipe'), /invalid recipe steps/);
});
test('reads recipe photos with a vision-capable deployment and reports invalid or truncated results', async t => {
  for (const [key, value] of Object.entries({ AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com', AZURE_OPENAI_API_KEY: 'test', AZURE_OPENAI_DEPLOYMENT: 'test' })) {
    const previous = process.env[key];
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    process.env[key] = value;
  }
  const image = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64')}`;
  let request, finishReason = 'stop', text = 'Cake\n2 eggs\nBake for 20 minutes.';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: finishReason, message: { content: text } }] }) };
  });
  assert.equal(await readPhoto(image), text);
  assert.equal(request.messages[1].content[1].image_url.url, image);
  assert.match(request.messages[0].content, /Do not invent/);
  assert.equal(request.response_format, undefined);
  finishReason = 'length';
  await assert.rejects(readPhoto(image), /cut off/);
  finishReason = 'stop'; text = '';
  await assert.rejects(readPhoto(image), /no readable content/);
  await assert.rejects(readPhoto('data:image/png;base64,SGVsbG8='), /do not match/);
  await assert.rejects(readPhoto('data:image/svg+xml;base64,SGVsbG8='), /JPEG, PNG or WebP/);
  await assert.rejects(readPhoto(`data:image/png;base64,${'A'.repeat(7 * 1024 * 1024)}`), /5 MiB/);
});
test('photo endpoint enforces origin, type and payload limits', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = `http://127.0.0.1:${server.address().port}/api/photo-text`;
  const options = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const invalid = await fetch(address, options({ image: 'data:image/png;base64,SGVsbG8=' }));
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /do not match/);
  const badOrigin = await fetch(address, { ...options({}), headers: { origin: 'https://example.com', 'content-type': 'application/json' } });
  assert.equal(badOrigin.status, 403);
  const wrongType = await fetch(address, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'test' });
  assert.equal(wrongType.status, 415);
  const oversized = await fetch(address, options({ image: 'A'.repeat(7 * 1024 * 1024) }));
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /too large/);
});
test('photo endpoint returns a transcription from the configured deployment', async t => {
  for (const [key, value] of Object.entries({ AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com', AZURE_OPENAI_API_KEY: 'test', AZURE_OPENAI_DEPLOYMENT: 'test' })) {
    const previous = process.env[key];
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    process.env[key] = value;
  }
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return nativeFetch(url, options);
    assert.match(String(url), /^https:\/\/example\.openai\.azure\.com\//);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '2 eggs\nBake for 20 minutes.' } }] }) };
  });
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const image = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64')}`;
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/photo-text`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: '2 eggs\nBake for 20 minutes.' });
});
test('reads only unambiguous structured recipe total times', () => {
  const recipe = (name, totalTime) => ({ '@type': 'Recipe', name, totalTime });
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('Cabbage', 'PT1H45M')]), 'Cabbage'), 105);
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('A', 'PT30M'), recipe('B', 'P1DT2H')]), 'B'), 1560);
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('A', 'PT30M'), recipe('B', 'PT60M')]), 'Unknown'), null);
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('A', 'unknown')]), 'A'), null);
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('A', 'P1DT')]), 'A'), null);
  assert.equal(sourceTotalMinutes(JSON.stringify([recipe('A')]), 'A'), null);
  assert.equal(sourceTotalMinutes('plain recipe text', 'A'), null);
});
test('extracts structured recipe data from page metadata', () => {
  const html = '<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Roast"}]}</script><p>other</p>';
  assert.equal(JSON.parse(pageText(html))[0].name, 'Roast');
});
test('blocks local and private IPv4 addresses', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '::1']) assert.equal(publicIPv4(ip), false, ip);
  assert.equal(publicIPv4('8.8.8.8'), true);
});
test('returns a pinned public IPv4 address in both Node lookup callback formats', t => {
  const answers = [{ address: '8.8.8.8', family: 4 }, { address: '1.1.1.1', family: 4 }];
  const lookup = t.mock.method(dns, 'lookup', (_host, options, callback) => {
    assert.deepEqual(options, { all: true, family: 4 });
    callback(null, answers);
  });
  lookupPublicIPv4('example.com', { all: true }, (error, addresses) => {
    assert.equal(error, null);
    assert.deepEqual(addresses, [answers[0]]);
  });
  lookupPublicIPv4('example.com', { all: false }, (error, address, family) => {
    assert.equal(error, null);
    assert.equal(address, '8.8.8.8');
    assert.equal(family, 4);
  });
  lookup.mock.mockImplementation((_host, _options, callback) => callback(null, [...answers, { address: '127.0.0.1', family: 4 }]));
  lookupPublicIPv4('example.com', { all: true }, error => assert.match(error.message, /public IPv4/));
  lookup.mock.mockImplementation((_host, _options, callback) => callback(new Error('DNS error')));
  lookupPublicIPv4('example.com', { all: false }, error => assert.match(error.message, /public IPv4/));
});
test('local server serves app and reports missing Azure configuration', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = `http://127.0.0.1:${server.address().port}`;
  const home = await fetch(address);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Dishes/);
  const response = await fetch(address + '/api/interpret', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Example recipe' }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /not configured/);
  const badOrigin = await fetch(address + '/api/interpret', { method: 'POST', headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(badOrigin.status, 403);
});
