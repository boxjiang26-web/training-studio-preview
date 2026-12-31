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

async function verifyManagement(page, originalRequest) {
  const { data } = page;
  page.setData({ identifier: 'v27-sync-gym', password });
  page.login();
  await waitUntil(() => !data.busy && data.isAdmin, 'admin login');
  assert.equal(data.brandOpen, false);
  assert.equal(data.reassignOpen, false);
  assert.equal(data.appearanceOpen, false);
  page.toggleBrand();
  page.toggleReassign();
  page.toggleAppearance();
  const edit = (key, value) => page.field(evt({ key }, value));
  edit('brandName', '  星光训练馆  ');
  edit('brandSlogan', '同馆编辑中');
  edit('brandGoal', '8');
  page.saveGymBrand();
  assert.ok(data.brandOpen && data.brandDirty && !data.busy);
  edit('brandGoal', '4');
  page.pickReassignStudent(evt({}, '0'));
  page.pickReassignCoach(evt({}, '0'));
  const { reassignStudentId, reassignCoachId } = data;
  assert.ok(reassignStudentId && reassignCoachId);
  let remove = false;
  wx.request = options => {
    if (!options.url.includes('/coach/me?')) return originalRequest(options);
    return originalRequest({
      ...options,
      success(response) {
        const roster = response.data;
        roster.students.reverse();
        roster.students.forEach(student => { student.status = '未排课'; });
        roster.coaches.reverse();
        if (remove) {
          roster.students = roster.students.filter(student => student.id !== reassignStudentId);
          roster.coaches = roster.coaches.filter(coach => coach.id !== reassignCoachId);
        }
        options.success(response);
      },
    });
  };
  await page.loadRoster();
  assert.equal(data.brandName, '  星光训练馆  ');
  assert.equal(data.brandSlogan, '同馆编辑中');
  assert.equal(data.brandGoal, '4');
  assert.equal(data.roster.students[data.reassignStudentIndex].id, reassignStudentId);
  assert.equal(data.roster.coaches[data.reassignCoachIndex].id, reassignCoachId);
  assert.ok(data.reassignCoachIndex > 0);
  remove = true;
  await page.loadRoster();
  assert.ok(data.reassignMissing && data.reassignOpen);
  assert.equal(data.reassignStudentId, 0);
  assert.equal(data.reassignCoachId, 0);
  page.reassignStudent();
  assert.equal(data.busy, false);
  wx.request = originalRequest;
  await page.loadRoster();
  assert.equal(data.reassignStudentIndex, -1);
  assert.equal(data.reassignCoachIndex, -1);
  page.pickReassignStudent(evt({}, '0'));
  page.pickReassignCoach(evt({}, '0'));
  assert.equal(data.reassignMissing, false);
  let submitted;
  wx.request = options => {
    submitted = options;
    options.success({ statusCode: 400, data: { error: '拒绝修改' } });
  };
  page.reassignStudent();
  page.toggleReassign();
  page.pickReassignStudent(evt({}, '1'));
  await waitUntil(() => !data.busy, 'reassign failed');
  assert.deepEqual(submitted.data, { studentId: data.reassignStudentId, coachUserId: data.reassignCoachId });
  assert.ok(data.reassignOpen && data.error);
  page.saveGymBrand();
  page.toggleBrand();
  edit('brandName', '提交中禁止修改');
  await waitUntil(() => !data.busy, 'brand failed');
  assert.equal(data.brandName, '  星光训练馆  ');
  assert.ok(data.brandOpen && data.brandDirty && data.error);
  wx.request = originalRequest;
  page.saveGymBrand();
  await waitUntil(() => !data.busy, 'brand saved');
  assert.equal(data.error, '');
  assert.equal(data.brandDirty, false);
  assert.equal(data.brandName, '星光训练馆');
  assert.equal(data.roster.activeGym.defaultWeeklyGoal, 4);

  await page.loadSessionStats('2026-12');
  const previous = data.sessionStats;
  const requests = [];
  wx.request = options => requests.push(options);
  const respond = (request, body, statusCode = 200) => request.success({ statusCode, data: body });
  page.shiftStatsMonth(evt({ delta: 1 }));
  assert.equal(data.statsMonth, '2026-12');
  assert.match(requests[0].url, /month=2027-01/);
  respond(requests.shift(), { error: '月份读取失败' }, 400);
  await waitUntil(() => !data.busy, 'month failed');
  assert.equal(data.statsMonth, '2026-12');
  assert.equal(data.sessionStats, previous);
  const olderMonth = page.loadSessionStats('2026-11');
  const newerMonth = page.loadSessionStats('2026-10');
  respond(requests.pop(), { ...previous, month: '2026-10' });
  await newerMonth;
  respond(requests.pop(), { ...previous, month: '2026-11' });
  await olderMonth;
  assert.equal(data.statsMonth, '2026-10');

  const older = page.loadStaff();
  const newer = page.loadStaff();
  respond(requests.pop(), { staff: [{ userId: 123 }] });
  await newer;
  respond(requests.pop(), { staff: [{ userId: 321 }] });
  await older;
  assert.equal(data.staffList[0].userId, 123);
  edit('brandName', '待清除');
  edit('newStaffPass', 'temporary');
  page.inputStaffPass(evt({ id: 123 }, 'temporary'));
  page.setData({ joinCode: '111111' });
  const staleStaff = page.loadStaff();
  page.issueJoinCode();
  assert.equal(requests.length, 2);
  page.reset();
  respond(requests.shift(), { staff: [{ userId: 321 }] });
  respond(requests.shift(), { code: '222222' });
  await staleStaff;
  await waitUntil(() => !data.busy, 'stale join code');
  assert.deepEqual(data.staffList, []);
  assert.equal(data.joinCode, '');
  assert.equal(data.newStaffPass, '');
  assert.deepEqual(data.resetPassMap, {});
  assert.equal(data.brandName, '');
  for (const key of ['brandDirty', 'appearanceOpen', 'brandOpen', 'reassignOpen', 'reassignMissing']) {
    assert.equal(data[key], false, key);
  }
  assert.equal(data.reassignStudentId, 0);
  assert.equal(data.reassignCoachId, 0);
  wx.request = originalRequest;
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
    const picker = await import('../miniprogram/utils/strength-calc.ts');
    assert.equal(picker.inferLoadUnit('杠铃高杠深蹲', ['杠铃']), 'kg');
    assert.equal(picker.inferLoadUnit('平板支撑', ['自重']), '自重');
    assert.equal(picker.inferExerciseUnit('平板支撑'), '秒');
    assert.equal(picker.inferExerciseUnit('哑铃卧推'), '次');
    assert.equal(picker.inferLoadUnit('划船机'), '自重');
    assert.equal(picker.inferLoadUnit('倒蹬机'), 'kg');
    assert.equal(picker.inferExerciseUnit('跑步机'), '秒');
    const config = await import('../miniprogram/utils/config.ts');
    config.setApiBaseUrl(base);
    await import('../miniprogram/pages/coach/index.ts?v27-sync');

    // Login & load roster
    page.setData({ ...login, day });
    page.login();
    await waitUntil(() => !page.data.busy && page.data.roster?.students.length === 3, 'coach login');

    // A roster refresh must preserve the selected person and the unsent booking fields.
    page.toggleBookingForm();
    const selectedStudentId = page.data.bookingStudentId;
    page.pickBookingDay(evt({}, '2027-01-04'));
    page.field(evt({ key: 'bookingNote' }, '下肢力量'));
    page.toggleBookingForm();
    assert.equal(page.data.bookingFormOpen, false);
    page.toggleBookingForm();
    assert.equal(page.data.bookingDay, '2027-01-04');
    assert.equal(page.data.bookingNote, '下肢力量');

    const originalRequest = wx.request;
    wx.request = options => {
      if (!options.url.includes('/api/mp/coach/me?day=')) return originalRequest(options);
      return originalRequest({
        ...options,
        success(response) {
          response.data.students = response.data.students.map(student => ({
            ...student,
            status: student.id === selectedStudentId ? '未排课' : '训练中',
          }));
          options.success(response);
        },
      });
    };
    await page.loadRoster();
    assert.equal(page.data.roster.students[page.data.bookingStudentIndex].id, selectedStudentId);
    assert.equal(page.data.bookingDay, '2027-01-04');
    assert.equal(page.data.bookingNote, '下肢力量');

    wx.request = options => {
      if (!options.url.includes('/api/mp/coach/me?day=')) return originalRequest(options);
      return originalRequest({
        ...options,
        success(response) {
          response.data.students = response.data.students.filter(student => student.id !== selectedStudentId);
          options.success(response);
        },
      });
    };
    await page.loadRoster();
    assert.equal(page.data.bookingStudentIndex, -1);
    page.submitBooking();
    assert.match(page.data.bookingError, /选择.*学员/);
    wx.request = originalRequest;
    page.discardBookingDraft();
    await waitUntil(() => !page.data.bookingDraftActive, 'discard booking draft');
    await page.loadRoster();

    // An older response cannot replace the latest failed request with a false empty state.
    let heldBookingRequest;
    wx.request = options => {
      if (!options.url.includes('/api/mp/coach/bookings?')) return originalRequest(options);
      if (!heldBookingRequest) heldBookingRequest = options;
      else options.success({ statusCode: 400, data: { error: '模拟加载失败' } });
    };
    const olderBookingLoad = page.loadDayBookings('2026-12-29');
    await page.loadDayBookings('2026-12-30');
    assert.equal(page.data.bookingLoadState, 'error');
    heldBookingRequest.success({ statusCode: 200, data: { bookings: [] } });
    await olderBookingLoad;
    assert.equal(page.data.bookingLoadState, 'error');
    wx.request = originalRequest;
    await page.loadDayBookings(day);
    assert.equal(page.data.bookingLoadState, 'ready');

    // A conflict keeps the draft and reuses the same request ID after reopening.
    const bookingRequestIds = [];
    wx.request = options => {
      if (!options.url.endsWith('/api/mp/coach/bookings/create')) return originalRequest(options);
      bookingRequestIds.push(options.data.clientRequestId);
      options.success({ statusCode: 409, data: { error: '时间冲突，请重新选择' } });
    };
    page.toggleBookingForm();
    page.field(evt({ key: 'bookingNote' }, '保留草稿'));
    page.submitBooking();
    await waitUntil(() => !page.data.bookingBusy, 'booking conflict');
    assert.match(page.data.bookingError, /时间冲突/);
    assert.equal(page.data.bookingNote, '保留草稿');
    page.toggleBookingForm();
    page.toggleBookingForm();
    page.submitBooking();
    await waitUntil(() => !page.data.bookingBusy, 'booking conflict retry');
    assert.equal(bookingRequestIds.length, 2);
    assert.equal(bookingRequestIds[0], bookingRequestIds[1]);
    // Switching to New Student drawer must collapse booking form without discarding its draft/requestId.
    page.openNewStudentFromBooking();
    assert.equal(page.data.newStudentOpen, true);
    assert.equal(page.data.bookingFormOpen, false);
    assert.equal(page.data.bookingDraftActive, true);
    assert.equal(page.data.bookingNote, '保留草稿');
    page.openNewStudentFromBooking();
    assert.equal(page.data.newStudentOpen, true);
    page.toggleBookingForm();
    assert.equal(page.data.bookingFormOpen, true);
    assert.equal(page.data.newStudentOpen, false);
    assert.equal(page.data.bookingNote, '保留草稿');
    page.field(evt({ key: 'newStudentName' }, '跨馆临时名'));
    page.toggleNewStudent();
    assert.equal(page.data.newStudentOpen, true);
    wx.request = originalRequest;
    page.discardBookingDraft();
    await waitUntil(() => !page.data.bookingDraftActive, 'discard conflicted booking');
    // Resetting (e.g. gym switch / logout) must clear new-student drawer & roster filter state.
    const savedCoachToken = wx.getStorageSync('studio.coach:' + base);
    page.reset();
    assert.equal(page.data.newStudentOpen, false);
    assert.equal(page.data.newStudentName, '');
    assert.equal(page.data.newStudentCoachIndex, 0);
    assert.equal(page.data.coachFilterIndex, 0);
    assert.equal(page.data.coachFilterId, 0);
    await verifyManagement(page, originalRequest);
    wx.setStorageSync('studio.coach:' + base, savedCoachToken);
    await page.loadRoster();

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

    // A poll already on the wire must not replace a newer structural result.
    let staleDay;
    let mutations = 0;
    const oldSnapshot = structuredClone(page.data.state);
    wx.request = options => {
      if (options.url.includes('/coach/day?')) {
        staleDay = options;
        return;
      }
      if (options.url.endsWith('/floor/mutate')) {
        mutations++;
        assert.equal(options.data.planInstanceId, oldSnapshot.plan.instanceId);
      }
      return originalRequest(options);
    };
    const oldPoll = page.refreshProgress();
    assert.ok(staleDay);

    // Pending edit followed immediately by structural '+ 加一组' (floorAddSet) on superset exercise with setTargets!
    page.step(evt({ exercise: 0, set: 1, field: 'reps', delta: 1 })); // 8 -> 9 (pending debounce)
    page.floorAddSet(evt({ exercise: 0 }));
    assert.equal(page.data.structuralPending, true);
    page.floorAddSet(evt({ exercise: 0 }));
    await waitUntil(() => !page.data.structuralPending, 'synchronous structural lock');
    assert.equal(mutations, 1);
    wx.request = originalRequest;
    staleDay.success({ statusCode: 200, data: oldSnapshot });
    await oldPoll;
    assert.equal(page.data.rows[0].length, 4);
    assert.ok(!page.data.rows[0][3].userEdited);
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
    assert.equal(page.data.pickerMatches.length, 30);
    assert.ok(page.data.pickerTotal >= 600);
    page.loadMorePicker();
    assert.equal(page.data.pickerMatches.length, 60);
    const media = page.data.pickerMatches.find(item => item.video && item.en);
    assert.ok(media);
    page.togglePickerOption(evt({ name: media.name }));
    page.previewExercise(evt({ name: media.name }));
    assert.ok(page.data.pickerPreview.previewVideo);
    page.closePreview();
    assert.equal(page.data.pickerMatches.length, 60);
    assert.equal(page.data.pickerSelected[0].name, media.name);
    page.field(evt({ key: 'pickerQuery' }, media.en.toUpperCase()));
    assert.equal(page.data.pickerLimit, 30);
    assert.ok(page.data.pickerMatches.some(item => item.name === media.name));
    page.togglePickerOption(evt({ name: media.name }));
    const { buildCatalogIndex } = await import('../miniprogram/pages/coach/picker-helpers.ts');
    const [local] = buildCatalogIndex([{
      name: '封面动作', preview: '/exercise-media/sample', poster: 'https://example.invalid/f.webp',
      video: 'https://example.invalid/f.mp4', equipment: ['样例器械'],
    }], [], [], []);
    assert.equal(local.thumbnail, base + '/exercise-media/sample.webp');
    page.catalogIndex.push(local);
    page.field(evt({ key: 'pickerQuery' }, '样例器械'));
    assert.equal(page.data.pickerMatches[0].name, local.name);
    page.pickerImageError(evt({ name: local.name, src: local.thumbnail }));
    assert.equal(local.thumbnail, local.poster);
    page.pickerImageError(evt({ name: local.name, src: local.poster }));
    assert.equal(local.thumbnail, '');
    page.previewExercise(evt({ name: local.name }));
    page.previewError(evt({ src: local.previewVideo }));
    assert.equal(page.data.pickerPreview.previewVideo, local.video);
    page.closePreview();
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
    // Override automatic set count for the first item only.
    page.adjustPickerSelection(evt({ index: 0, delta: -1 }));
    assert.equal(page.data.pickerSelected[0].sets, 2);
    page.confirmPicker();
    await waitUntil(() => !page.data.structuralPending && page.data.state.plan?.kind === 'adhoc', 'adhoc picker start');
    // P1-5: newly created ad-hoc sets MUST start uncompleted (done: false) in Focus Mode!
    assert.equal(page.data.floorView, 'focus');
    assert.equal(page.data.state.plan.items.length, 2);
    assert.equal(page.data.rows[0].length, 2);
    assert.equal(page.data.rows[1].length, 3);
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

    assert.equal(page.data.canFinish, false);
    page.finish();
    assert.equal(page.data.finishOpen, false);
    page.manualRest(evt({ seconds: 120 }));
    assert.ok(page.data.restRemaining >= 119);
    page.cancelAdhoc();
    await waitUntil(() => !page.data.structuralPending && !page.data.state.plan, 'cancel last exercise');
    assert.equal(page.data.restRemaining, 0);
    assert.equal(page.data.rows.length, 0);
    assert.equal(storage.has(page.activeBucketKey), false);

    // Hold an append response while switching students. Only the original bucket may change.
    page.openFloorPicker();
    page.togglePickerOption(evt({ name: '哑铃卧推' }));
    page.field(evt({ key: 'pickerQuery' }, '课堂新动作甲'));
    assert.equal(page.data.pickerCanUseFreeText, true);
    page.pickFreeTextExercise();
    assert.equal(page.data.pickerSelected.length, 2);
    let releaseStart;
    wx.request = options => {
      if (!options.url.endsWith('/adhoc/save')) return originalRequest(options);
      assert.equal(options.data.prefill, true);
      assert.ok(options.data.entries.every(entry => !('sets' in entry) && !entry.setLogs));
      releaseStart = () => originalRequest(options);
    };
    page.confirmPicker();
    const originalBucket = page.currentBucket();
    page.switchPinned(evt({ id: studentA }));
    page.openFloorPicker();
    page.field(evt({ key: 'pickerQuery' }, '甲的输入'));
    await waitUntil(() => !page.data.catalogLoading, 'active student catalog');
    const activeRoster = page.data.roster;
    wx.request = originalRequest;
    releaseStart();
    await waitUntil(() => !originalBucket.structuralPending, 'late start');
    assert.equal(page.data.roster, activeRoster);
    assert.equal(page.data.pickerOpen, true);
    assert.equal(page.data.pickerQuery, '甲的输入');
    page.closePicker();
    page.switchPinned(evt({ id: studentC }));
    assert.equal(page.data.state.plan.items.length, 2);
    assert.ok(page.data.rows.flat().every(entry => entry.prefilled && !entry.userEdited));
    const firstId = page.data.focusMove.id;
    page.groupFloor(evt({ method: 'superset' }));
    await waitUntil(() => !page.data.structuralPending, 'bind group');
    assert.deepEqual(page.data.groupLabels, ['超级组 A', '超级组 A']);
    page.groupFloor(evt({ method: 'normal' }));
    await waitUntil(() => !page.data.structuralPending, 'unbind group');
    assert.deepEqual(page.data.groupLabels, ['', '']);
    page.moveFloor(evt({ delta: 1 }));
    await waitUntil(() => !page.data.structuralPending, 'move');
    assert.equal(page.data.focus.exercise, 1);
    assert.equal(page.data.focusMove.id, firstId);
    page.input(evt({ exercise: 1, set: 0, field: 'weight' }, '42.5'));
    page.step(evt({ exercise: 1, set: 0, field: 'reps', delta: 5 }));
    page.applyToRemaining();
    assert.equal(page.data.rows[1][1].weight, 42.5);
    assert.equal(page.data.rows[1][1].reps, 5);
    assert.equal(page.data.rows[1][1].prefilled, true);
    assert.equal(page.data.rows[1][1].userEdited, false);
    page.choose(evt({ index: 1 }));
    page.field(evt({ key: 'pickerQuery' }, '哑铃卧推测试'));
    page.confirmPicker();
    await waitUntil(() => !page.data.pickerOpen, 'rename with performance');
    assert.equal(page.data.focusMove.id, firstId);
    assert.equal(page.data.focusMove.name, '哑铃卧推测试');
    assert.equal(page.data.rows[1][0].weight, 42.5);
    assert.equal(page.data.rows[1][0].userEdited, true);
    page.openAttributes();
    page.setData({ exerciseRest: '90', exerciseCue: '慢放', exerciseLoad: 'lb' });
    page.saveAttributes();
    await waitUntil(() => !page.data.attributesOpen, 'attribute update');
    assert.equal(page.data.focusMove.restSec, 90);
    assert.equal(page.data.focusMove.cue, '慢放');
    assert.equal(page.data.rows[1][0].weight, 93.7);
    page.openPlanTemplate();
    assert.equal(page.data.includeLoad, false);
    page.setData({ planTemplateName: '课堂训练' });
    page.savePlanTemplate();
    await waitUntil(() => !page.data.templateOpen, 'save plan template');

    const prompts = [];
    const normalModal = wx.showModal;
    wx.showModal = options => {
      prompts.push(options.content);
      options.success({ confirm: true });
    };
    page.finish();
    page.pickSessionRpe(evt({ value: 7 }));
    page.setData({ coachNote: '下次加量' });
    const ids = [];
    wx.request = options => {
      if (!options.url.endsWith('/coach/feedback')) return originalRequest(options);
      ids.push(options.data.clientRequestId);
      assert.equal(options.data.trimAdhoc, true);
      assert.equal(options.data.setLogs.flat().filter(entry => entry.done).length, 1);
      if (ids.length > 1) return originalRequest(options);
      return originalRequest({
        ...options,
        success(response) {
          assert.equal(response.statusCode, 200);
          options.fail({ errno: 600001 });
        },
      });
    };
    await page.submitFinish();
    assert.equal(page.data.finishOpen, true);
    assert.equal(page.data.completedCount, 0);
    await page.submitFinish();
    assert.ok(ids[0]);
    assert.deepEqual(ids, [ids[0], ids[0]]);
    assert.match(prompts[0], /1 组已手填/);
    assert.match(prompts[1], /课堂新动作甲/);
    assert.equal(page.data.state.plan.items.length, 1);
    const savedFeedback = page.data.state.feedback;
    assert.equal(savedFeedback.coachNote, '下次加量');
    wx.request = originalRequest;
    wx.showModal = normalModal;

    await page.reopenFeedback();
    const reopened = page.currentBucket();
    assert.ok(reopened.reopened && reopened.reopenToken);
    page.finish();
    assert.equal(page.data.coachNote, '下次加量');
    assert.equal(page.data.sessionRpe, 7);
    page.closePanel();
    page.step(evt({ exercise: 0, set: 0, field: 'reps', delta: 5 }));
    const backup = storage.get(reopened.key);
    assert.equal(backup.planInstanceId, reopened.planInstanceId);
    assert.equal(backup.reopenToken, reopened.reopenToken);
    assert.equal(backup.reopenDraft.rpe, 7);
    await page.cancelReopen();
    assert.deepEqual(page.data.state.feedback, savedFeedback);
    await page.reopenFeedback();
    assert.notEqual(page.currentBucket().reopenToken, backup.reopenToken);
    for (const stale of [backup, {
      ...backup, reopenToken: page.currentBucket().reopenToken, planInstanceId: 'old-instance',
    }]) {
      storage.set(reopened.key, stale);
      await page.loadDay(page.data.learner);
      assert.equal(page.data.conflict.kind, 'plan_changed');
      await page.ensureSyncStore().resolveConflict(page.currentBucket(), 'cloud');
      assert.equal(page.data.rows[0][0].reps, 5);
    }
    page.floorAddSet(evt({ exercise: 0 }));
    await waitUntil(() => !page.data.structuralPending, 'reopen add_set');
    assert.equal(page.data.rows[0].length, 2);
    assert.ok(!page.data.rows[0][1].userEdited);
    page.finish();
    page.setData({ coachNote: '复核完成' });
    await page.submitFinish();
    assert.equal(page.data.state.feedback.id, savedFeedback.id);
    assert.equal(page.data.state.feedback.coachNote, '复核完成');

    page.setData({ day: '2026-12-29' });
    await page.loadDay(page.data.learner);
    page.startFrom(evt());
    await waitUntil(() => !page.data.structuralPending, 'last session');
    assert.equal(page.data.rows[0][0].reps, 5);
    assert.equal(page.data.canFinish, false);
    page.openAttributes();
    page.switchAttribute(evt({ field: 'unit' }));
    page.saveAttributes();
    await waitUntil(() => !page.data.attributesOpen, 'clear incompatible logs');
    assert.equal(page.data.focusMove.unit, '秒');
    assert.equal(page.data.rows[0][0].reps, null);
    page.step(evt({ exercise: 0, set: 0, field: 'reps', delta: 15 }));
    await page.resetSingleAdhocLogs();
    await page.save();
    assert.equal(page.data.canFinish, false);
    await page.loadDay(page.data.learner);
    assert.equal(page.data.rows[0][0].reps, null);
    page.cancelAdhoc();
    await waitUntil(() => !page.data.structuralPending && !page.data.state.plan, 'cancel after clear');
    await page.openStartTemplates();
    const template = page.data.templates.find(item => item.name === '课堂训练');
    assert.ok(template);
    page.startFrom(evt({ id: template.id }));
    await waitUntil(() => !page.data.structuralPending, 'template start');
    assert.equal(page.data.state.plan.kind, 'adhoc');
    assert.equal(page.data.state.plan.items.length, 2);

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

    page.editDraftField(evt({ index: 0, key: 'qtyText' }, '14'));
    page.switchPinned(evt({ id: studentA }));
    await waitUntil(() => !page.data.busy && page.data.learner.id === studentA, 'switch after pending draft');
    const outgoingDraft = await coach(`day?student=${studentC}&day=${planDay}`);
    assert.equal(outgoingDraft.draft.items[0].qty, 14);
    assert.equal(page.data.draftItems.length, 0);
    page.switchPinned(evt({ id: studentC }));
    await waitUntil(() => !page.data.busy && page.data.learner.id === studentC, 'return to saved draft');
    assert.equal(page.data.draftItems[0].qtyText, '14');

    const replaceDay = '2027-01-12';
    await coach.publish(studentC, replaceDay, [
      { name: '俯卧撑', sets: 2, qty: 12, unit: '次', loadUnit: '自重' },
    ]);
    page.setData({ day: replaceDay, subTab: 'execute' });
    await page.loadDay(page.data.learner);
    page.choose(evt({ index: 0 }));
    page.field(evt({ key: 'pickerQuery' }, '上斜俯卧撑测试'));
    page.confirmPicker();
    await waitUntil(() => !page.data.pickerOpen, 'replace scheduled with custom name');
    assert.equal(page.data.focusMove.name, '上斜俯卧撑测试');
    assert.equal(page.data.focusMove.qty, 12);
    assert.equal(page.data.rows[0].length, 2);
    page.floorAddSet(evt({ exercise: 0 }));
    await waitUntil(() => !page.data.structuralPending, 'scheduled extra set');
    let confirmation;
    wx.showModal = options => {
      confirmation = options;
    };
    page.floorRemoveSet(evt({ exercise: 0, set: 2 }));
    assert.ok(confirmation);
    page.step(evt({ exercise: 0, set: 2, field: 'reps', delta: 1 }));
    confirmation.success({ confirm: true });
    await page.save();
    assert.equal(page.data.rows[0].length, 3);
    assert.equal(page.data.rows[0][2].reps, 13);
    wx.showModal = normalModal;

    const copyDay = '2027-01-18';
    await coach.publish(studentC, copyDay, [
      {
        name: '杠铃高杠深蹲', sets: 5, qty: 8, unit: '次', loadUnit: 'kg', load: 50,
        setTargets: [8, 7, 6, 5, 4].map(qty => ({ qty, load: 50 })),
      },
      { name: '平板支撑', sets: 2, qty: 30, unit: '秒', loadUnit: '自重' },
      { name: '卷腹', sets: 2, qty: 10, unit: '次', loadUnit: '自重' },
    ]);
    page.setData({ day: copyDay });
    const learner = page.data.learner;
    await page.loadDay(learner);
    const store = page.ensureSyncStore();
    const bucket = page.currentBucket();
    const flush = () => store.flush(bucket);
    const logs = () => bucket.operations.map(event => event.description);
    const focus = exercise => page.jumpFocus(evt({ exercise, set: 0 }));
    const source = { exercise: 0, set: 0 };
    const plan = structuredClone(bucket.state.plan);
    const timed = structuredClone(bucket.rows[1]);
    page.change(source, { weight: 0, unit: 'lb', reps: null });
    page.change({ exercise: 0, set: 2 }, { reps: 11 });
    page.toggle(evt({ exercise: 0, set: 3 }));
    focus(0);
    const before = structuredClone(bucket.rows[0]);
    const seq = bucket.editSeq;
    page.applyToRemaining();
    assert.match(notices.at(-1), /跳过手填 1 组/);
    assert.equal(bucket.editSeq, seq + 1);
    assert.deepEqual(bucket.rows[0][0], before[0]);
    assert.deepEqual(bucket.rows[0].slice(2, 4), before.slice(2, 4));
    assert.deepEqual(bucket.rows[1], timed);
    assert.deepEqual(bucket.state.plan, plan);
    for (const set of [1, 4]) {
      assert.deepEqual(bucket.rows[0][set], {
        ...before[set], weight: 0, unit: 'lb', prefilled: true, userEdited: false, done: false,
      });
      assert.equal(bucket.weightTexts[0][set], '0');
    }
    assert.deepEqual(logs(), []);
    holdNextWorkout = true;
    const firstSave = flush();
    assert.deepEqual(logs(), []);
    page.change(source, { weight: 102.5, reps: 0 });
    page.applyToRemaining();
    await heldWorkoutResolver();
    assert.ok(await firstSave);
    assert.deepEqual(logs(), ['杠铃高杠深蹲 · 套用到后续 2 组', '杠铃高杠深蹲 · 套用到后续 2 组']);
    assert.equal(bucket.state.workout.setLogs[0][1].reps, 0);
    assert.equal(bucket.state.workout.setLogs[0][1].weight, 102.5);
    assert.equal(bucket.weightTexts[0][1], '102.5');
    const unchanged = bucket.editSeq;
    page.applyToRemaining();
    assert.equal(bucket.editSeq, unchanged);
    assert.equal(bucket.debounceTimer, null);
    assert.equal(logs().length, 2);

    focus(1);
    assert.equal(page.data.focusShowWeight, false);
    page.change({ exercise: 1, set: 0 }, { reps: null });
    await flush();
    const emptySeq = bucket.editSeq;
    page.applyToRemaining();
    assert.match(notices.at(-1), /请先输入参考重量或时长/);
    assert.equal(bucket.editSeq, emptySeq);
    assert.equal(bucket.debounceTimer, null);
    const seconds = reps => {
      page.change({ exercise: 1, set: 0 }, { reps });
      page.applyToRemaining();
    };
    seconds(3600);
    assert.equal(bucket.rows[1][1].reps, 3600);
    assert.equal(bucket.rows[1][1].weight, null);
    assert.ok(await flush());
    assert.match(logs().at(-1), /平板支撑 · 套用到后续 1 组/);
    focus(2);
    page.change({ exercise: 2, set: 0 }, { reps: 12 });
    page.applyToRemaining();
    assert.equal(bucket.rows[2][1].reps, 12);
    // A manual edit replacing the target before the debounce expires cancels this event.
    page.change({ exercise: 2, set: 1 }, { reps: 14 });
    assert.ok(await flush());
    assert.equal(logs().length, 3);
    focus(1);
    const confirmed = logs();
    for (const status of [403, 0, 409]) {
      seconds(status);
      forceNextWorkoutStatus = status;
      offline = !status;
      assert.equal(await flush(), false);
      offline = false;
      assert.deepEqual(bucket.pendingOperations, []);
      if (status === 409) {
        assert.ok(await store.resolveConflict(bucket, 'cloud'));
        assert.equal(bucket.rows[1][1].reps, 0);
      } else {
        assert.ok(await flush());
      }
      assert.deepEqual(logs(), confirmed);
    }

    // Same-content success, remote poll racing local edits, and late A -> B -> A receipts.
    seconds(10);
    seconds(0);
    const priorRev = bucket.workoutRev;
    assert.ok(await flush());
    assert.equal(bucket.workoutRev, priorRev);
    assert.deepEqual(logs(), confirmed);
    const { readStamp } = await import('../miniprogram/pages/coach/sync-store.ts');
    const stamp = readStamp(bucket);
    seconds(20);
    const remote = structuredClone(bucket.state);
    remote.workout.rev++;
    assert.equal(store.mergeRemotePoll(bucket, remote, stamp), false);
    assert.deepEqual(bucket.pendingOperations, []);
    assert.ok(await flush());
    assert.deepEqual(logs(), confirmed);
    holdNextWorkout = true;
    seconds(25);
    const late = flush();
    await page.loadDay(page.data.roster.students.find(student => student.id === studentB));
    await page.loadDay(learner);
    assert.equal(page.currentBucket(), bucket);
    await heldWorkoutResolver();
    assert.ok(await late);
    assert.deepEqual(logs(), confirmed);
    holdNextWorkout = true;
    seconds(35);
    const replaced = flush();
    const reopenedState = structuredClone(bucket.state);
    reopenedState.workout.reopened = true;
    reopenedState.workout.reopenToken = 'another-session';
    store.applyDay(bucket, reopenedState);
    await heldWorkoutResolver();
    assert.equal(await replaced, false);
    assert.deepEqual(bucket.pendingOperations, []);
    assert.deepEqual(logs(), []);

    page.onUnload();
  } finally {
    page?.onUnload?.();
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.wx;
  }
}
