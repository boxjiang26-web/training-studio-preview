import assert from 'node:assert/strict';
import { item, password, registerMiniProgramImports } from './support.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';

export default async function verify(api, base) {
  const admin = await api.gym('mobile-22');
  const coach = await api.staff(admin, 'mobile-22-coach');
  const other = await api.gym('mobile-22-other');
  const { id: student } = await coach('students', { name: '甲' });
  const { id: hidden } = await admin('students', { name: '乙' });
  const { id: outside } = await other('students', { name: '丙' });
  const day = '2026-12-21';
  const next = '2026-12-22';
  const last = '2026-12-23';
  const login = { identifier: 'mobile-22-coach', password };
  const { token } = await api('mp/coach/login', login);
  const learner = await api.bind(coach, student, 'mobile-22-student');
  const roster = 'mp/coach/me?day=' + day;
  await learner(roster, undefined, 401);
  await coach(roster, undefined, 401);
  async function mobile(path, data, status = 200, bearer = token) {
    const response = await fetch(base + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + result.error);
    return result;
  }

  await mobile('mp/me', undefined, 401);
  await mobile(roster, undefined, 401, coach.token);
  for (const id of [hidden, outside]) {
    await mobile('mp/coach/day?student=' + id + '&day=' + day, undefined, 403);
  }
  const plan = await coach.publish(student, day);
  await coach.publish(student, next);
  const [webStudent] = (await coach('me')).students;
  assert.deepEqual((await mobile(roster)).students, [{
    id: student, name: '甲', status: '待训练', inProgress: false,
    weeklyGoal: 3, coachUserId: coach.id, coachName: login.identifier,
    profileRev: webStudent.profileRev, isMinor: false, substituteCoaches: [],
    injuryTags: [], goalTags: [], primaryGoal: '',
    lowReadiness: false, readinessScore: null, isSubstitute: false, bound: true, activeBindCode: null,
    recentHighlights: { day: null, exercises: [], assessments: [] },
    recentExerciseNames: [],
    recentAssessmentMetrics: [],
  }]);
  const change = { student, day, offset: 1, following: false };
  await mobile('mp/coach/reschedule', change, 409);
  change.following = true;
  const stale = await mobile('mp/coach/reschedule', change);
  await coach('draft', { student, day: next, items: [item], rev: 1 });
  await mobile('mp/coach/reschedule', { ...change, version: stale.version }, 409);
  await coach('draft/delete', { student, day: next, rev: 2 });
  const preview = await mobile('mp/coach/reschedule', change);
  assert.deepEqual(preview.moves, [{ from: day, to: next }, { from: next, to: last }]);
  await mobile('mp/coach/reschedule', { ...change, version: preview.version });
  await coach('reschedule', { ...change, version: preview.version }, 409);
  assert.equal((await learner('mp/day?day=' + day)).plan, null);
  assert.equal((await learner('mp/day?day=' + next)).plan.id, plan);
  await mobile('mp/coach/replace-exercise', { student, day: next, index: 0, plan, name: '俯卧撑' });
  const updated = (await learner('mp/day?day=' + next)).plan;
  assert.equal(updated.items[0].name, '俯卧撑');
  const setLogs = createInitialSetLogs(updated.items);
  setLogs[0][0].done = true;
  const record = { student, day: next, plan: updated.id, rev: 0, setLogs };
  await mobile('mp/coach/workout', record);
  await coach('reschedule', { ...change, day: next }, 409);
  const later = { ...change, day: next, afterOnly: true, plan: updated.id };
  const trainingPreview = await mobile('mp/coach/reschedule', later);
  assert.deepEqual(trainingPreview.moves, [{ from: last, to: '2026-12-24' }]);
  await mobile('mp/coach/reschedule', { ...later, version: trainingPreview.version });
  assert.equal((await learner('mp/day?day=' + next)).workout.setLogs[0][0].done, true);
  assert.equal((await learner('mp/day?day=' + last)).plan, null);
  await learner('mp/workout', { ...record, setLogs: createInitialSetLogs(updated.items) }, 409);
  await mobile('mp/coach/feedback', { ...record, rev: 1 });
  assert.equal((await learner('mp/day?day=' + next)).feedback.source, 'coach');
  await coach('reschedule', { ...change, day: next }, 409);

  const finishedPreview = await coach('reschedule', later);
  assert.deepEqual(finishedPreview.moves, [{ from: '2026-12-24', to: '2026-12-25' }]);
  await coach('reschedule', { ...later, version: finishedPreview.version });
  assert.equal((await learner('mp/day?day=' + next)).feedback.source, 'coach');
  await coach('reschedule', { ...later, day: '2026-12-25' }, 409);
  const emptyPreview = await coach('reschedule', { ...later, day: last, plan: null });
  assert.deepEqual(emptyPreview.moves, [{ from: '2026-12-25', to: '2026-12-26' }]);
  await coach.publish(student, last);
  const source = '2026-12-27';
  const occupied = '2026-12-28';
  const spare = '2026-12-29';
  const missed = await coach.publish(student, source);
  const active = await coach.publish(student, occupied);
  const ongoing = { student, day: occupied, plan: active, rev: 0, setLogs };
  await mobile('mp/coach/workout', ongoing);
  const moveOne = { student, day: occupied, plan: active, following: false, offset: 1, cascade: true };
  const single = await coach('reschedule', moveOne);
  assert.deepEqual(single.moves, [{ from: occupied, to: spare, hasProgress: true }]);
  const insert = { ...moveOne, day: source, plan: missed };
  const chain = await mobile('mp/coach/reschedule', insert);
  assert.deepEqual(chain.moves, [{ from: source, to: occupied, hasProgress: false }, ...single.moves]);
  const changed = [[{ ...setLogs[0][0], weight: 18.5 }]];
  await mobile('mp/coach/workout', { ...ongoing, rev: 1, setLogs: changed });
  await coach('reschedule', { ...insert, version: chain.version }, 409);
  assert.equal((await learner('mp/day?day=' + source)).plan.id, missed);
  const fresh = await coach('reschedule', insert);
  await mobile('mp/coach/reschedule', { ...insert, version: fresh.version });
  const incoming = await learner('mp/day?day=' + occupied);
  assert.equal(incoming.plan.id, missed);
  assert.deepEqual(incoming.dayPlanIds, [missed]);
  const preserved = await learner('mp/day?day=' + spare);
  assert.equal(preserved.plan.id, active);
  assert.equal(preserved.workout.setLogs[0][0].weight, 18.5);
  assert.equal(preserved.workout.setLogs[0][0].done, true);
  const standalone = { ...moveOne, day: spare };
  const standalonePreview = await coach('reschedule', standalone);
  await coach('reschedule', { ...standalone, version: standalonePreview.version });
  assert.equal((await learner('mp/day?day=2026-12-30')).workout.setLogs[0][0].weight, 18.5);
  await coach('reschedule', { ...moveOne, day: next, plan: updated.id }, 409);
  const earlier = await coach.publish(student, day);
  await coach('reschedule', { ...moveOne, day, plan: earlier }, 409);
  assert.equal((await learner('mp/day?day=' + day)).plan.id, earlier);
  const accidental = '2027-01-02';
  const original = await coach.publish(student, accidental);
  const baseline = createInitialSetLogs((await learner('mp/day?day=' + accidental)).plan.items);
  const tapped = structuredClone(baseline);
  tapped[0][0].done = true;
  const tap = { student, day: accidental, plan: original, rev: 0, setLogs: tapped };
  await mobile('mp/coach/workout', tap);
  await mobile('mp/coach/workout', { ...tap, rev: 1, setLogs: baseline });
  const retry = { ...moveOne, day: accidental, plan: original };
  const cancelled = await coach('reschedule', retry);
  assert.equal(cancelled.moves[0].hasProgress, false);
  await coach('reschedule', { ...retry, cascade: false });
  const cycleInput = { student, goal: '训练', weeks: 2, start: day };
  const cycle = (await coach('coach/cycle/create', cycleInput)).id;
  const days = [[item], [], [], [], [], [], []];
  await coach('coach/cycle/save', { student, cycle, days, idx: 0, rev: 0 });
  const { id: templateId } = await coach('coach/cycle/save-template', { student, cycle, name: '两周' });
  await other('coach/cycle/create', { ...cycleInput, student: outside, templateId }, 404);
  const copy = await admin('coach/cycle/create', { ...cycleInput, student: hidden, templateId });
  const cloned = await admin('coach/cycle/load', { student: hidden, cycle: copy.id, idx: 0 });
  assert.equal(cloned.published, 0);
  assert.equal(cloned.days[0][0].name, item.name);
  await admin('coach/cycle/save', { student: hidden, cycle: copy.id, idx: 0, days: days.reverse(), rev: 1 });
  assert.equal((await coach('coach/cycle/load', { student, cycle, idx: 0 })).days[0].length, 1);
  await mobile('mp/coach/logout', {});
  await mobile(roster, undefined, 401);

  const hooks = registerMiniProgramImports();
  const storage = new Map();
  let page;
  globalThis.Page = options => {
    page = { ...options, setData(patch) { Object.assign(this.data, patch); } };
  };
  const modals = [];
  globalThis.wx = {
    showModal(options) {
      modals.push(options.content);
      options.success({ confirm: true });
    },
    showToast() {},
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    request({ url, data, header, success, fail }) {
      fetch(url, {
        headers: header, method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      }).then(async response => success({ statusCode: response.status, data: await response.json() }), fail);
    },
  };
  try {
    const config = await import('../miniprogram/utils/config.ts');
    config.setApiBaseUrl(base);
    await import('../miniprogram/pages/coach/index.ts?v22');
    page.setData({ ...login, day: last });
    page.login();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.password, '');
    assert.equal(page.data.roster?.students.length, 1, page.data.error);
    await page.loadDay(page.data.roster.students[0]);
    const { id: unboundId } = await coach('students', { name: '未绑学员' });
    await page.loadRoster();
    const unboundLearner = page.data.roster.students.find(s => s.id === unboundId);
    assert.equal(unboundLearner.bound, false);
    await page.loadDay(unboundLearner);
    page.issueBindCode();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.match(page.data.bindCode, /^\d{6}$/);
    const issued = page.data.bindCode;
    await page.loadRoster();
    await page.loadDay(page.data.roster.students.find(s => s.id === unboundId));
    assert.equal(page.data.bindCode, issued);
    await page.loadDay({ ...unboundLearner, activeBindCode: { code: issued, expiresAt: Date.now() - 1 } });
    assert.equal(page.data.bindCode, '');
    page.field({ currentTarget: { dataset: { key: 'editWeight' } }, detail: { value: '265.3' } });
    assert.equal(page.data.editWeight, '265.3');
    const rejectedWeight = page.field({
      currentTarget: { dataset: { key: 'editWeight' } },
      detail: { value: '265.31' },
    });
    assert.equal(rejectedWeight, '265.3');
    page.saveStudentSettings();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.equal(page.data.state.studentBodyWeightKg, 265.3);
    const mainLearner = page.data.roster.students.find(s => s.id === student);
    await page.loadDay(mainLearner);
    assert.equal(page.data.bindCode, '');
    page.scope({ detail: { value: '3' } });
    page.input({ currentTarget: { dataset: { exercise: 0, set: 0, field: 'weight' } }, detail: { value: '20.' } });
    assert.equal(page.data.weightTexts[0][0], '20.');
    page.input({ currentTarget: { dataset: { exercise: 0, set: 0, field: 'weight' } }, detail: { value: '' } });
    page.step({ currentTarget: { dataset: { exercise: 0, set: 0, delta: 0.5 } } });
    assert.equal(page.data.shiftIndex, 1);
    assert.equal(page.data.shiftMode, 'later');
    await page.save();
    assert.equal((await learner('mp/day?day=' + last)).workout.setLogs[0][0].weight, 0.5);
    page.toggleShift();
    page.scope({ detail: { value: '1' } });
    page.postpone();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.match(modals[0], /保留当天，仅顺延后续/);
    assert.equal(page.data.shiftOpen, false);
    assert.equal(page.data.rows[0][0].weight, 0.5);
    assert.ok((await learner('mp/day?day=2026-12-26')).plan);
    // Test backward shift from miniprogram coach workbench (pull 2026-12-26 back to 2026-12-25).
    page.toggleShift();
    page.direction({ currentTarget: { dataset: { dir: -1 } } });
    assert.equal(page.data.shiftDir, -1);
    assert.match(page.data.shiftOptions[0], /前移/);
    page.scope({ detail: { value: '1' } });
    page.postpone();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.match(modals[1], /保留当天，仅回退后续/);
    assert.ok((await learner('mp/day?day=2026-12-25')).plan);
    assert.equal((await learner('mp/day?day=2026-12-26')).plan, null);
    // V2.4 mobile coach: semi-private pin/switch, unplanned ad-hoc save, conditioned test, and stage summary.
    page.togglePin({ currentTarget: { dataset: { id: student } } });
    page.togglePin({ currentTarget: { dataset: { id: unboundId } } });
    assert.equal(page.data.pinnedStudents.length, 2);
    page.switchPinned({ currentTarget: { dataset: { id: unboundId } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.learner.id, unboundId);
    assert.equal(page.data.state.plan, null);
    page.openFloorPicker();
    page.field({ currentTarget: { dataset: { key: 'pickerQuery' } }, detail: { value: '箱式深蹲' } });
    page.confirmPicker();
    for (let n = 0; n < 100 && page.data.structuralPending; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.rows[0].length, 3);
    for (const [field, value] of [['weight', '65'], ['reps', '6']]) {
      page.input({ currentTarget: { dataset: { exercise: 0, set: 0, field } }, detail: { value } });
    }
    page.finish();
    page.setData({ coachNote: '稳' });
    await page.submitFinish();
    assert.equal(page.data.state.feedback.coachNote, '稳');
    assert.equal(page.data.state.feedback.setLogs[0][0].weight, 65);
    assert.equal(page.data.state.feedback.setLogs[0][0].reps, 6);
    assert.equal(page.data.state.plan.kind, 'adhoc');
    assert.equal(page.data.state.feedback.source, 'coach');
    page.toggleTest();
    page.setData({ testMetric: '纵跳', testUnit: 'cm', testCondition: '无摆臂', testScore: '44', testNote: '首测' });
    page.saveTest();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(page.data.state.recentAssessmentMetrics.some(m => m.metric === '纵跳' && m.condition === '无摆臂'));

    // V2.6 P0-1: Lossless draft editing preserves setTargets, method, groupId, tempo & allows empty qty while typing.
    const complexDay = '2026-12-29';
    await coach('draft', {
      student: unboundId,
      day: complexDay,
      rev: 0,
      items: [
        {
          name: '杠铃高杠深蹲', sets: 2, qty: 8, unit: '次', loadUnit: 'kg', load: 60, tempo: '3010',
          method: 'superset', groupId: 'a',
          setTargets: [{ qty: 10, load: 40, warmup: true }, { qty: 6, load: 60, targetRpe: 8 }],
        },
        {
          name: '俯卧撑', sets: 2, qty: 12, unit: '次', loadUnit: '自重',
          method: 'superset', groupId: 'a',
        },
      ],
    });
    page.setData({ day: complexDay });
    await page.loadDay(page.data.learner);
    assert.ok(page.data.draftItems[0].structureBadges.some(b => b.includes('超级组')));
    assert.ok(page.data.draftItems[0].structureBadges.some(b => b.includes('逐组目标')));
    page.editDraftField({ currentTarget: { dataset: { index: 0, key: 'qtyText' } }, detail: { value: '' } });
    assert.equal(page.data.draftItems[0].qtyText, '');
    page.editDraftField({ currentTarget: { dataset: { index: 0, key: 'qtyText' } }, detail: { value: '12' } });
    page.editDraftNum({ currentTarget: { dataset: { index: 0, key: 'sets', delta: 1 } } });
    page.saveDraft({ currentTarget: { dataset: { publish: '0' } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    const preservedDraft = (await coach(`day?student=${unboundId}&day=${complexDay}`)).draft.items[0];
    assert.equal(preservedDraft.method, 'superset');
    assert.equal(preservedDraft.groupId, 'a');
    assert.equal(preservedDraft.tempo, '3010');
    assert.equal(preservedDraft.qty, 12);
    assert.equal(preservedDraft.sets, 3);
    assert.equal(preservedDraft.setTargets.length, 3);
    assert.deepEqual(preservedDraft.setTargets.map(target => target.qty), [12, 12, 12]);
    assert.equal(preservedDraft.setTargets[0].warmup, true);
    assert.equal(preservedDraft.setTargets[1].load, 60);

    const draftEvent = (key, value, delta = 1) => ({
      currentTarget: { dataset: { index: 0, key, delta } },
      detail: { value },
    });
    page.editDraftField(draftEvent('loadText', '20.'));
    assert.equal(page.data.draftItems[0].setTargets[1].load, 60);
    assert.equal(page.editDraftField(draftEvent('loadText', '20.55')), '20.');
    page.editDraftField(draftEvent('loadText', '20.5'));
    page.editDraftNum(draftEvent('load', '', 0.5));
    page.editDraftNum(draftEvent('qty', '', -1));
    page.editDraftField(draftEvent('rpeText', '7.5'));
    for (const target of page.data.draftItems[0].setTargets) {
      assert.equal(target.qty, 11);
      assert.equal(target.load, 21);
      assert.equal(target.targetRpe, 7.5);
    }
    page.cycleDraftLoadUnit(draftEvent());
    assert.ok(page.data.draftItems[0].setTargets.every(target => target.load === null));
    assert.equal(page.data.draftItems[0].setTargets[0].warmup, true);
    assert.equal(page.data.draftItems[0].tempo, '3010');
    const { toDraftViews } = await import('../miniprogram/pages/coach/helpers.ts');
    const extra = toDraftViews([{ name: '平板支撑', sets: 1, qty: 60, unit: '秒', loadUnit: '自重' }]);
    page.setData({ draftItems: [...page.data.draftItems, ...extra] });
    page.moveDraftItem(draftEvent());
    assert.deepEqual(page.data.draftItems.map(row => row.name), ['平板支撑', '杠铃高杠深蹲', '俯卧撑']);
    page.removeDraftItem({ currentTarget: { dataset: { index: 2 } } });
    assert.equal(page.data.draftItems[1].groupId, undefined);
    assert.ok(!page.data.draftItems[1].structureBadges.some(b => b.includes('超级组')));
    assert.ok(page.data.draftItems[1].structureBadges.some(b => b.includes('逐组目标')));
    assert.equal(await page.flushDraftAutoSave(), true);
    const cleaned = (await coach(`day?student=${unboundId}&day=${complexDay}`)).draft.items[1];
    assert.equal(cleaned.groupId, undefined);
    assert.equal(cleaned.setTargets[0].warmup, true);

    // V2.6 P0-2: Ephemeral batch distribute sends members directly without creating junk teams.
    await coach('coach/templates/create', { name: '无痕分发模板', student: unboundId, day: complexDay });
    await page.loadResources();
    const teamsBefore = page.data.teams.length;
    page.setData({ distTemplateIndex: 0, distDay: '2026-12-31', distSelectedIds: [unboundId] });
    page.batchDistribute();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    await page.loadResources();
    assert.equal(page.data.teams.length, teamsBefore);

    // V2.6 Editorial WYSIWYG Report sub-tab (no radar/deduction, supports biweek range & liftHighlights).
    page.switchSubTab({ currentTarget: { dataset: { sub: 'report' } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.ok(page.data.synthesis && Array.isArray(page.data.synthesis.liftHighlights));
    assert.equal('radar' in page.data.synthesis, false);
    assert.equal('deduction' in page.data.synthesis, false);
    assert.ok(page.data.editorial);
    page.pickReportRange({ currentTarget: { dataset: { range: 'biweek' } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.reportRange, 'biweek');
    page.switchTab({ currentTarget: { dataset: { tab: 'report' } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.equal(page.data.tab, 'report');
    assert.ok(page.data.synthesis && page.data.editorial);
    page.switchTab({ currentTarget: { dataset: { tab: 'overview' } } });
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.ok(page.data.overview && page.data.overview.totalStudents >= 2);
    assert.ok(page.data.sessionStats && page.data.sessionStats.role === 'coach');
    assert.deepEqual(page.data.sessionStats.coaches, []);
    assert.equal(page.data.monthlyBars.length, 6);
    assert.ok(Array.isArray(page.data.painAlertViews));
  } finally {
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.wx;
  }

  // Backward shift (rollback days) invariants on a dedicated student timeline.
  const { id: studentBack } = await coach('students', { name: '回退测试' });
  const learnerBack = await api.bind(coach, studentBack, 'mobile-22-back-student');
  const { token: backToken } = await api('mp/coach/login', login);
  await coach('reschedule', { student: studentBack, day: '2027-01-12', offset: 0, following: false }, 400);
  await coach('reschedule', { student: studentBack, day: '2027-01-12', offset: -366, following: false }, 400);
  const doneBefore = await coach.publish(studentBack, '2027-01-08');
  const doneLogs = createInitialSetLogs((await learnerBack('mp/day?day=2027-01-08')).plan.items);
  doneLogs[0][0].done = true;
  await mobile('mp/coach/feedback', { student: studentBack, day: '2027-01-08', plan: doneBefore, rev: 0, setLogs: doneLogs }, 200, backToken);
  const keepEarly = await coach.publish(studentBack, '2027-01-10');
  const pullA = await coach.publish(studentBack, '2027-01-12');
  const pullB = await coach.publish(studentBack, '2027-01-13');
  const backAll = { student: studentBack, day: '2027-01-12', offset: -1, following: true, cascade: false };
  const backAllPreview = await coach('reschedule', backAll);
  assert.deepEqual(backAllPreview.moves, [
    { from: '2027-01-12', to: '2027-01-11' },
    { from: '2027-01-13', to: '2027-01-12' },
  ]);
  await coach('reschedule', { ...backAll, version: backAllPreview.version });
  assert.equal((await learnerBack('mp/day?day=2027-01-10')).plan.id, keepEarly);
  assert.equal((await learnerBack('mp/day?day=2027-01-11')).plan.id, pullA);
  assert.equal((await learnerBack('mp/day?day=2027-01-12')).plan.id, pullB);
  assert.equal((await learnerBack('mp/day?day=2027-01-13')).plan, null);
  await coach('reschedule', { student: studentBack, day: '2027-01-11', offset: -1, following: true, cascade: false }, 409);
  const pullALogs = createInitialSetLogs((await learnerBack('mp/day?day=2027-01-11')).plan.items);
  pullALogs[0][0].done = true;
  pullALogs[0][0].weight = 22.5;
  await mobile('mp/coach/workout', { student: studentBack, day: '2027-01-11', plan: pullA, rev: 0, setLogs: pullALogs }, 200, backToken);
  const backCascade = { student: studentBack, day: '2027-01-12', offset: -1, following: false, cascade: true };
  const backCascadePreview = await mobile('mp/coach/reschedule', backCascade, 200, backToken);
  assert.deepEqual(backCascadePreview.moves, [
    { from: '2027-01-10', to: '2027-01-09', hasProgress: false },
    { from: '2027-01-11', to: '2027-01-10', hasProgress: true },
    { from: '2027-01-12', to: '2027-01-11', hasProgress: false },
  ]);
  await mobile('mp/coach/reschedule', { ...backCascade, version: backCascadePreview.version }, 200, backToken);
  assert.equal((await learnerBack('mp/day?day=2027-01-09')).plan.id, keepEarly);
  const shiftedProgress = await learnerBack('mp/day?day=2027-01-10');
  assert.equal(shiftedProgress.plan.id, pullA);
  assert.equal(shiftedProgress.workout.setLogs[0][0].weight, 22.5);
  assert.equal((await learnerBack('mp/day?day=2027-01-11')).plan.id, pullB);
  assert.equal((await learnerBack('mp/day?day=2027-01-12')).plan, null);
  await coach('reschedule', { student: studentBack, day: '2027-01-11', offset: -1, following: false, cascade: true }, 409);
  assert.equal((await learnerBack('mp/day?day=2027-01-08')).plan.id, doneBefore);
  assert.equal((await learnerBack('mp/day?day=2027-01-11')).plan.id, pullB);
  const laterPull = await coach.publish(studentBack, '2027-01-13');
  const backLater = { student: studentBack, day: '2027-01-11', offset: -1, following: true, afterOnly: true, cascade: false };
  const backLaterPreview = await coach('reschedule', backLater);
  assert.deepEqual(backLaterPreview.moves, [{ from: '2027-01-13', to: '2027-01-12' }]);
  await coach('reschedule', { ...backLater, version: backLaterPreview.version });
  assert.equal((await learnerBack('mp/day?day=2027-01-11')).plan.id, pullB);
  assert.equal((await learnerBack('mp/day?day=2027-01-12')).plan.id, laterPull);
  await coach('reschedule', backLater, 409);
  // Stale backward preview must be rejected with 409 after plan/draft changes.
  await coach.publish(studentBack, '2027-01-15');
  const staleBack = { student: studentBack, day: '2027-01-15', offset: -1, following: false, cascade: false };
  const staleBackPreview = await coach('reschedule', staleBack);
  await coach('draft', { student: studentBack, day: '2027-01-15', items: [item], rev: (await coach('day?student=' + studentBack + '&day=2027-01-15')).draft.rev });
  await coach('reschedule', { ...staleBack, version: staleBackPreview.version }, 409);
  // Codex P1 regression: rev must remain globally monotonic after backward + forward shifts so stale drafts cannot overwrite.
  const { id: studentRev } = await coach('students', { name: '版本单调测试' });
  await coach.publish(studentRev, '2027-02-11'); // rev 1
  await coach.publish(studentRev, '2027-02-12'); // rev 1
  await coach('draft', { student: studentRev, day: '2027-02-12', items: [item], rev: 1 }); // rev 2
  const revBack = { student: studentRev, day: '2027-02-12', offset: -2, following: false, cascade: false };
  const revBackPreview = await coach('reschedule', revBack);
  await coach('reschedule', { ...revBack, version: revBackPreview.version }); // moves to 2027-02-10 with rev >= 3
  const revFwd = { student: studentRev, day: '2027-02-11', offset: 1, following: false, cascade: false };
  const revFwdPreview = await coach('reschedule', revFwd);
  await coach('reschedule', { ...revFwd, version: revFwdPreview.version }); // moves to 2027-02-12 with rev > 2
  await coach('draft', { student: studentRev, day: '2027-02-12', items: [item], rev: 2 }, 409);
  await mobile('mp/coach/logout', {}, 200, backToken);
}
