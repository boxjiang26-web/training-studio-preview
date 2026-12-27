import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { password, registerMiniProgramImports } from './support.mjs';

function evt(dataset = {}, value = '') {
  return { currentTarget: { dataset }, detail: { value } };
}

async function waitUntil(predicate, label, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error('等待超时: ' + label);
}

export default async function verify(api, base) {
  const wxml = fs.readFileSync(new URL('../miniprogram/pages/coach/index.wxml', import.meta.url), 'utf8');
  assert.ok(wxml.includes('focus-card'));
  assert.ok(wxml.includes('picker-sheet'));
  assert.ok(wxml.includes('rest-pill'));
  assert.ok(wxml.includes('complete-cta'));

  const admin = await api.gym('v27-sync-gym');
  const coach = await api.staff(admin, 'v27-sync-coach');
  const login = { identifier: 'v27-sync-coach', password };
  const { id: studentA } = await coach('students', { name: '学员甲' });
  const { id: studentB } = await coach('students', { name: '学员乙' });
  const { id: studentC } = await coach('students', { name: '无计划丙' });

  const day = '2026-12-28';
  // Publish superset with setTargets on studentA (3 sets each) and standard plan on studentB
  await coach.publish(studentA, day, [
    {
      name: '杠铃高杠深蹲',
      sets: 3,
      qty: 8,
      unit: '次',
      loadUnit: 'kg',
      load: 60,
      restSec: 90,
      method: 'superset',
      groupId: 'a',
      setTargets: [
        { qty: 10, load: 40, warmup: true },
        { qty: 8, load: 60, targetRpe: 8 },
        { qty: 6, load: 70, targetRpe: 9 },
      ],
    },
    {
      name: '俯卧撑',
      sets: 3,
      qty: 12,
      unit: '次',
      loadUnit: '自重',
      restSec: 60,
      method: 'superset',
      groupId: 'a',
    },
  ]);
  await coach.publish(studentB, day, [
    { name: '平板支撑', sets: 2, qty: 45, unit: '秒', loadUnit: '自重', restSec: 45 },
  ]);

  const hooks = registerMiniProgramImports();
  const storage = new Map();
  const notices = [];
  let page;
  let offline = false;
  let holdNextWorkout = false;
  let heldWorkoutResolver = null;
  let forceNextWorkoutStatus = 0;

  globalThis.Page = options => {
    page = {
      ...options,
      setData(patch) {
        Object.assign(this.data, patch);
      },
    };
  };
  globalThis.wx = {
    showModal(options) {
      options.success({ confirm: true });
    },
    showToast({ title }) {
      notices.push(title);
    },
    vibrateShort() {},
    getStorageSync: key => (storage.has(key) ? structuredClone(storage.get(key)) : ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    request({ url, data, header, method, success, fail }) {
      if (offline) {
        fail({ errMsg: 'request:fail offline', errno: 600001 });
        return;
      }
      if (forceNextWorkoutStatus && url.endsWith('/api/mp/coach/workout')) {
        const st = forceNextWorkoutStatus;
        forceNextWorkoutStatus = 0;
        success({ statusCode: st, data: { error: '模拟数据校验失败' } });
        return;
      }
      const runFetch = () => fetch(url, {
        headers: header,
        method: method || (data ? 'POST' : 'GET'),
        body: data ? JSON.stringify(data) : undefined,
      }).then(
        async response => success({ statusCode: response.status, data: await response.json() }),
        fail,
      );
      if (holdNextWorkout && url.endsWith('/api/mp/coach/workout')) {
        holdNextWorkout = false;
        heldWorkoutResolver = runFetch;
        return;
      }
      void runFetch();
    },
  };

  try {
    const picker = await import('../miniprogram/pages/coach/picker-helpers.ts');
    assert.equal(picker.inferLoadUnit('杠铃高杠深蹲', ['杠铃']), 'kg');
    assert.equal(picker.inferLoadUnit('平板支撑', ['自重']), '自重');
    assert.equal(picker.inferExerciseUnit('平板支撑'), '秒');
    assert.equal(picker.inferExerciseUnit('哑铃卧推'), '次');
    const config = await import('../miniprogram/utils/config.ts');
    config.setApiBaseUrl(base);
    await import('../miniprogram/pages/coach/index.ts?v27-sync');

    // Login & load roster
    page.setData({ ...login, day });
    page.login();
    await waitUntil(() => !page.data.busy && page.data.roster?.students.length === 3, 'coach login');

    // Pin studentA & studentB for semi-private coaching (coachUserId isolated storage key!)
    page.togglePin(evt({ id: studentA }));
    page.togglePin(evt({ id: studentB }));
    assert.equal(page.data.pinnedStudents.length, 2);

    page.searchRoster(evt({}, '学员乙'));
    assert.deepEqual(page.data.filteredStudents.map(student => student.id), [studentB]);
    page.searchRoster(evt({}, '#' + studentA));
    assert.equal(page.data.filteredStudents[0].id, studentA);
    page.searchRoster(evt({}, '不匹配的名字'));
    assert.deepEqual(page.data.filteredStudents, []);
    assert.equal(page.data.pinnedStudents.length, 2);
    page.clearRosterSearch();
    assert.equal(page.data.filteredStudents.length, 3);

    // Select studentA -> lands in default Focus Mode on (0, 0)
    const idxA = page.data.filteredStudents.findIndex(s => s.id === studentA);
    page.select(evt({ index: idxA, id: studentA }));
    await waitUntil(() => !page.data.busy && page.data.learner?.id === studentA, 'load studentA');
    assert.equal(page.data.floorView, 'focus');
    assert.deepEqual({ exercise: page.data.focus.exercise, set: page.data.focus.set }, { exercise: 0, set: 0 });
    assert.equal(page.data.focusShowWeight, true);
    assert.equal(page.data.focusRow.sets[0].warmup, true);

    // Excel 261218 #1: kg input rejects 2 decimal places, preserves "20." intermediate & accepts "42.5"
    const rejected = page.input(evt({ exercise: 0, set: 0, field: 'weight' }, '42.51'));
    assert.notEqual(rejected, '42.51');
    page.input(evt({ exercise: 0, set: 0, field: 'weight' }, '42.'));
    assert.equal(page.data.focusWeightText, '42.');
    page.input(evt({ exercise: 0, set: 0, field: 'weight' }, '42.5'));
    assert.equal(page.data.rows[0][0].weight, 42.5);
    assert.equal(page.data.busy, false, 'input must NEVER lock global busy');

    // Toggle set 0 of superset A -> 0ms optimistic, ZERO global busy flicker, auto-advances to superset partner B set 0!
    page.toggle(evt({ exercise: 0, set: 0 }));
    assert.equal(page.data.busy, false, 'toggle must NEVER lock global busy');
    assert.equal(page.data.rows[0][0].done, true);
    assert.deepEqual({ exercise: page.data.focus.exercise, set: page.data.focus.set }, { exercise: 1, set: 0 });
    // Superset partner is bodyweight push-up -> weight row auto-hidden!
    assert.equal(page.data.focusShowWeight, false);
    // Round not finished yet -> no rest timer started yet
    assert.equal(page.data.restRemaining, 0);

    // Complete superset partner B set 0 -> round complete -> advances to A set 1 AND starts quiet rest pill!
    page.toggle(evt({ exercise: 1, set: 0 }));
    assert.equal(page.data.busy, false);
    assert.deepEqual({ exercise: page.data.focus.exercise, set: page.data.focus.set }, { exercise: 0, set: 1 });
    assert.ok(page.data.restRemaining > 0, 'rest pill starts after superset round');

    // Wait for debounced background sync to finish cleanly
    await waitUntil(() => page.data.syncStatus === 'synced' && !page.data.dirty, 'debounced sync A');
    const serverA1 = await coach(`day?student=${studentA}&day=${day}`);
    assert.equal(serverA1.workout.setLogs[0][0].weight, 42.5);
    assert.equal(serverA1.workout.setLogs[0][0].done, true);
    assert.equal(serverA1.workout.setLogs[1][0].done, true);

    // Switch to studentB (populates cache), then back to studentA (0ms instant switch!)
    page.switchPinned(evt({ id: studentB }));
    await waitUntil(() => !page.data.busy && page.data.learner?.id === studentB, 'load studentB');
    assert.equal(page.data.focusMove.name, '平板支撑');
    assert.equal(page.data.focusShowWeight, false);
    // Timed exercise: toggleSetTimer works
    page.toggleSetTimer();
    assert.ok(page.data.setTimerRemaining > 0);
    // Switching back to cached studentA is 0ms with ZERO busy!
    page.switchPinned(evt({ id: studentA }));
    assert.equal(page.data.learner.id, studentA);
    assert.equal(page.data.busy, false);

    // P0-3 concurrency test: hold W1 for studentA, edit A again while in flight, switch A -> B -> A, release W1
    holdNextWorkout = true;
    page.step(evt({ exercise: 0, set: 1, field: 'weight', delta: 2.5 })); // 60 -> 62.5
    await waitUntil(() => Boolean(heldWorkoutResolver), 'hold W1 in flight');
    // Edit again while W1 is still in flight
    page.step(evt({ exercise: 0, set: 1, field: 'weight', delta: 2.5 })); // 62.5 -> 65
    // Switch to B and edit B concurrently!
    page.switchPinned(evt({ id: studentB }));
    assert.equal(page.data.learner.id, studentB);
    page.toggle(evt({ exercise: 0, set: 0 }));
    // Switch back to A -> newer value 65 MUST still be intact!
    page.switchPinned(evt({ id: studentA }));
    assert.equal(page.data.learner.id, studentA);
    assert.equal(page.data.rows[0][1].weight, 65);
    // Release W1 -> must NOT overwrite 65 with 62.5, AND must advance rev & automatically sync 65!
    heldWorkoutResolver();
    heldWorkoutResolver = null;
    await waitUntil(() => page.data.syncStatus === 'synced' && !page.data.dirty, 'follow-up sync 65');
    assert.equal(page.data.rows[0][1].weight, 65);
    const serverA2 = await coach(`day?student=${studentA}&day=${day}`);
    assert.equal(serverA2.workout.setLogs[0][1].weight, 65);

    // Pending edit followed immediately by structural '+ 加一组' (floorAddSet) on superset exercise with setTargets!
    page.step(evt({ exercise: 0, set: 1, field: 'reps', delta: 1 })); // 8 -> 9 (pending debounce)
    page.floorAddSet(evt({ exercise: 0 }));
    await waitUntil(() => !page.data.structuralPending && page.data.state.plan.items[0].sets === 4, 'floorAddSet');
    assert.equal(page.data.rows[0][1].reps, 9, 'pending edit flushed before structural mutate');
    assert.equal(page.data.focus.exercise, 0);
    assert.equal(page.data.focus.set, 3, 'focus jumped to newly added extra set');
    assert.equal(page.data.focusSetTarget, '现场加练 · 无预设目标');
    assert.equal(page.data.focusCanRemoveSet, true);
    assert.equal(page.data.focusRow.sets[3].warmup, false);
    // Switch to directory view and verify no crash & 4 sets shown
    page.setFloorView(evt({ view: 'directory' }));
    assert.equal(page.data.floorView, 'directory');
    assert.equal(page.data.directory[0].sets.length, 4);
    // Remove extra set cleanly
    page.floorRemoveSet(evt({ exercise: 0, set: 3 }));
    await waitUntil(() => !page.data.structuralPending && page.data.state.plan.items[0].sets === 3, 'floorRemoveSet');
    assert.equal(page.data.focus.set, 2);

    // P0-4: 400 validation error must mark status 'error' (NOT 'offline')
    forceNextWorkoutStatus = 400;
    page.step(evt({ exercise: 0, set: 2, field: 'weight', delta: 0.5 }));
    await waitUntil(() => page.data.syncStatus === 'error', '400 classified as error');
    assert.notEqual(page.data.syncStatus, 'offline');
    // Retry succeeds cleanly
    page.retrySync();
    await waitUntil(() => page.data.syncStatus === 'synced', 'retry after 400');

    // P0-4: Offline backup & reconnect recovery
    offline = true;
    page.step(evt({ exercise: 0, set: 2, field: 'weight', delta: 2.5 }));
    await waitUntil(() => page.data.syncStatus === 'offline', 'offline status');
    const savedKey = page.activeBucketKey;
    assert.ok(storage.has(savedKey), 'offline backup persisted to storage');
    offline = false;
    page.retrySync();
    await waitUntil(() => page.data.syncStatus === 'synced', 'reconnect retry');
    assert.equal(storage.has(savedKey), false, 'offline backup cleared after sync');

    // P0-4: 409 same_plan conflict detection & local rebase resolution
    const currentServerA = await coach(`day?student=${studentA}&day=${day}`);
    const remoteLogs = structuredClone(currentServerA.workout.setLogs);
    remoteLogs[0][2].reps = 5;
    await coach('coach/workout', {
      student: studentA, day, plan: currentServerA.plan.id, rev: currentServerA.workout.rev, setLogs: remoteLogs,
    });
    page.step(evt({ exercise: 0, set: 2, field: 'reps', delta: 1 }));
    await waitUntil(() => page.data.syncStatus === 'conflict' && page.data.conflict?.kind === 'same_plan', 'same_plan 409');
    assert.ok(page.data.conflict.diffs.length >= 1);
    page.resolveConflict(evt({ choice: 'local' }));
    await waitUntil(() => page.data.syncStatus === 'synced' && !page.data.conflict, 'resolve same_plan local');

    // P0-4: 409 plan_changed conflict strictly forbids cross-plan overwrite
    const latestA = await coach(`day?student=${studentA}&day=${day}`);
    await coach('coach/floor/append', {
      student: studentA, day, plan: latestA.plan.id, rev: latestA.plan.rev, workoutRev: latestA.workout.rev,
      entry: { name: '绳索面拉', reps: 15, load: 20 },
    });
    page.step(evt({ exercise: 0, set: 2, field: 'reps', delta: 1 }));
    await waitUntil(() => page.data.syncStatus === 'conflict' && page.data.conflict?.kind === 'plan_changed', 'plan_changed 409');
    page.resolveConflict(evt({ choice: 'local' }));
    await waitUntil(() => !page.data.conflict && page.data.state.plan.items.length === 3, 'plan_changed forced cloud adoption');

    // First-class Unplanned Ad-Hoc Picker with FREE-TEXT personal exercise name + optional muscle tag + multi-select!
    page.back();
    await waitUntil(() => !page.data.busy && page.data.learner === null, 'back to roster');
    const idxC = page.data.filteredStudents.findIndex(s => s.id === studentC);
    page.select(evt({ index: idxC, id: studentC }));
    await waitUntil(() => !page.data.busy && page.data.learner?.id === studentC, 'load unplanned studentC');
    assert.equal(page.data.state.plan, null);
    page.openFloorPicker();
    await waitUntil(() => !page.data.catalogLoading && page.catalogItems.length >= 600, 'coach catalog loaded');
    // Type personal naming habit not in catalog
    page.field(evt({ key: 'pickerQuery' }, '宽拉自创'));
    assert.equal(page.data.pickerCanUseFreeText, true);
    page.pickFreeMuscle(evt({ muscle: '背' }));
    page.pickFreeTextExercise();
    // Also multi-select a second exercise from catalog
    page.pickPickerGroup(evt({ group: '臀腿' }));
    assert.ok(page.data.pickerMatches.length > 0);
    page.togglePickerOption(evt({ name: page.data.pickerMatches[0].name }));
    assert.equal(page.data.pickerSelected.length, 2);
    // Increase sets of first item to 2
    page.adjustPickerSelection(evt({ index: 0, delta: 1 }));
    assert.equal(page.data.pickerSelected[0].sets, 2);
    page.confirmPicker();
    await waitUntil(() => !page.data.structuralPending && page.data.state.plan?.kind === 'adhoc', 'adhoc picker start');
    // P1-5: newly created ad-hoc sets MUST start uncompleted (done: false) in Focus Mode!
    assert.equal(page.data.floorView, 'focus');
    assert.equal(page.data.state.plan.items.length, 2);
    assert.equal(page.data.rows[0].length, 2);
    assert.equal(page.data.rows[0][0].done, false);
    assert.equal(page.data.focusMove.name, '宽拉自创');
    // Custom exercise persisted with chosen muscle tag '背'!
    const { exercises } = await coach('coach/exercises');
    const savedCustom = exercises.find(e => e.name === '宽拉自创');
    assert.ok(savedCustom);
    assert.deepEqual(savedCustom.muscles, ['背']);
    // Remove second ad-hoc exercise cleanly; last remaining ad-hoc exercise shows reset instead of remove!
    page.floorRemoveExercise(evt({ exercise: 1 }));
    await waitUntil(() => !page.data.structuralPending && page.data.state.plan.items.length === 1, 'remove 2nd adhoc');
    assert.equal(page.data.focusCanRemoveExercise, false);
    assert.equal(page.data.focusCanResetAdhoc, true);

    // P0-5: Independent Daily Plan Draft Auto-Save with stable ID backfill & invalid-input skip
    const planDay = '2027-01-05';
    page.setData({ day: planDay });
    await page.loadDay(page.data.learner);
    page.switchSubTab(evt({ sub: 'plan' }));
    await waitUntil(() => !page.data.busy && page.data.subTab === 'plan', 'switch to plan subTab');
    page.openPlanPicker();
    page.field(evt({ key: 'pickerQuery' }, '哑铃卧推'));
    page.togglePickerOption(evt({ name: '哑铃卧推' }));
    page.confirmPicker();
    await waitUntil(() => page.data.draftStatus === '草稿已自动保存' && !page.data.draftDirty, 'draft auto-saved');
    const stableId = page.data.draftItems[0].id;
    assert.ok(stableId, 'server stable exercise id backfilled onto draftItem');
    // Blank qty while typing must NOT send invalid draft to server
    page.editDraftField(evt({ index: 0, key: 'qtyText' }, ''));
    assert.equal(page.data.draftStatusTone, 'orange');
    // Restore valid qty -> auto-saves & keeps the EXACT SAME stable server ID!
    page.editDraftField(evt({ index: 0, key: 'qtyText' }, '12'));
    await waitUntil(() => page.data.draftStatus === '草稿已自动保存' && !page.data.draftDirty, 'draft re-saved');
    assert.equal(page.data.draftItems[0].id, stableId, 'stable exercise id preserved across auto-saves');
    const serverDraft = (await coach(`day?student=${studentC}&day=${planDay}`)).draft;
    assert.equal(serverDraft.items[0].id, stableId);
    assert.equal(serverDraft.items[0].qty, 12);

    page.onUnload();
  } finally {
    page?.onUnload?.();
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.wx;
  }
}
