import React, { useState } from 'react';
import type { GymStaff, MeResponse } from '../../shared/types';
import { api } from '../api';
import { Brand, CodeButton, StaffOptions, useAction } from './controls';

interface GymProps {
  me: MeResponse;
  staff: GymStaff[];
  refresh: () => Promise<void>;
}

export function GymPanel({ me, staff, refresh }: GymProps) {
  const [brand, setBrand] = useState(me.activeGym);
  const [coach, setCoach] = useState(me.gymRole ? me.user.id : 0);
  const [filter, setFilter] = useState(0);
  const staffAction = useAction();
  const assignAction = useAction();
  const brandAction = useAction();

  function saveWith(
    action: ReturnType<typeof useAction>,
    path: string,
    data: Record<string, unknown>,
    successMsg: string,
    form?: HTMLFormElement,
  ) {
    action.run(async () => {
      await api('gym/' + path, data);
      form?.reset();
      await refresh();
    }, successMsg);
  }

  const activeStaffCount = staff.filter((person) => !person.disabled).length;
  const studentCounts = new Map<number, number>();
  for (const s of me.students) {
    studentCounts.set(s.coachUserId, (studentCounts.get(s.coachUserId) ?? 0) + 1);
  }
  const canManageAdmin = Boolean(me.isSuperadmin);

  return (
    <>
      <section className="gym-staff-top">
        <div className="health-head">
          <h3>教练团队</h3>
          <span className="pill neutral">
            在职 {activeStaffCount} 人 · 学员 {me.students.length} 人
          </span>
        </div>
        <p className="muted-hint">
          {canManageAdmin
            ? '超管可开通教练与馆长账号，双端通用。'
            : '馆长可新建本馆教练账号（双端通用）；馆长角色仅限平台管理员开通。'}
        </p>
        <form
          className="staff-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const raw = Object.fromEntries(new FormData(form));
            saveWith(
              staffAction,
              'staff/create',
              { ...raw, role: canManageAdmin ? raw.role || 'coach' : 'coach' },
              '已保存',
              form,
            );
          }}
        >
          <label>
            教职姓名
            <input name="displayName" required placeholder="例如：张教练" />
          </label>
          <label>
            登录账号
            <input name="username" required placeholder="字母或数字" />
          </label>
          <label>
            手机号
            <input name="phone" type="tel" placeholder="选填" />
          </label>
          <label>
            初始密码
            <input name="password" type="password" autoComplete="new-password" required placeholder="登录密码" />
          </label>
          {canManageAdmin && (
            <label>
              角色
              <select name="role" defaultValue="coach">
                <option value="coach">教练</option>
                <option value="gym_admin">馆长</option>
              </select>
            </label>
          )}
          <button disabled={staffAction.busy}>创建账号</button>
        </form>
        {staffAction.notice}

        <details className="attach-details">
          <summary>关联已有跨馆教练账号</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const raw = Object.fromEntries(new FormData(form));
              saveWith(
                staffAction,
                'staff/attach',
                { ...raw, role: canManageAdmin ? raw.role || 'coach' : 'coach' },
                '已保存',
                form,
              );
            }}
          >
            <label>
              关联已有教练账号或手机号
              <input name="identifier" required placeholder="输入已存在账号或手机号" />
            </label>
            {canManageAdmin && (
              <label>
                本馆角色
                <select name="role" defaultValue="coach">
                  <option value="coach">教练</option>
                  <option value="gym_admin">馆长</option>
                </select>
              </label>
            )}
            <button className="alt" disabled={staffAction.busy}>
              关联至本馆
            </button>
          </form>
        </details>

        {staff.map((person) => {
          const canOperate =
            person.userId !== me.user.id &&
            !person.isSuperadmin &&
            (canManageAdmin || person.role !== 'gym_admin');
          return (
          <article key={person.userId}>
            <div className="management-row">
              <div>
                <strong>{person.displayName}</strong>{' '}
                <span className={person.role === 'gym_admin' ? 'pill' : 'pill neutral'}>
                  {person.role === 'coach' ? '教练' : '馆长'}
                </span>{' '}
                <span className="pill neutral">
                  带教 {person.studentCount ?? studentCounts.get(person.userId) ?? 0} 人
                </span>
                <small>
                  账号：{person.username}
                  {person.phone ? ` · ${person.phone}` : ''}
                </small>
              </div>
              <span className={person.disabled ? 'pill warn' : 'pill good'}>
                {person.disabled ? '已停用' : '在职'}
              </span>
              {canOperate && (
                <>
                  <button
                    className="alt"
                    disabled={staffAction.busy}
                    onClick={() => {
                      if (!person.disabled && !confirm(`确认停用「${person.displayName}」的本馆权限？`)) return;
                      saveWith(
                        staffAction,
                        'staff/status',
                        { userId: person.userId, disabled: !person.disabled },
                        '已保存',
                      );
                    }}
                  >
                    {person.disabled ? '启用' : '停用'}
                  </button>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const form = event.currentTarget;
                      saveWith(
                        staffAction,
                        'staff/reset-password',
                        { userId: person.userId, newPassword: new FormData(form).get('newPassword') },
                        '已保存',
                        form,
                      );
                    }}
                  >
                    <input
                      aria-label={person.displayName + '的新密码'}
                      required
                      name="newPassword"
                      type="password"
                      autoComplete="new-password"
                      placeholder="新密码"
                    />
                    <button disabled={staffAction.busy}>重置密码</button>
                  </form>
                </>
              )}
            </div>
          </article>
          );
        })}
      </section>

      <section className="panel-surface">
        <h3>学员归属分配与入馆码</h3>
        {assignAction.notice}
        <label>
          入馆负责教练
          <select value={coach} onChange={(e) => setCoach(Number(e.target.value))}>
            <option value={0}>选择教练</option>
            <StaffOptions staff={staff} />
          </select>
        </label>
        {staff.some((s) => s.userId === coach && !s.disabled) && (
          <CodeButton key={coach} coachUserId={coach} label="生成公开入馆码" />
        )}
        <label>
          按教练筛选学员
          <select value={filter} onChange={(e) => setFilter(Number(e.target.value))}>
            <option value={0}>全部教练</option>
            {staff.map((s) => (
              <option key={s.userId} value={s.userId}>
                {s.displayName}
              </option>
            ))}
          </select>
        </label>
        {me.students
          .filter((s) => !filter || s.coachUserId === filter)
          .map((s) => (
            <article key={s.id + '-' + s.coachUserId}>
              <form
                className="management-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  const coachUserId = Number(new FormData(event.currentTarget).get('coachUserId'));
                  if (coachUserId !== s.coachUserId)
                    saveWith(assignAction, 'students/reassign', { studentId: s.id, coachUserId }, '已保存');
                }}
              >
                <div>
                  {s.name} · #{s.id}
                  <small>当前教练 · {s.coachName}</small>
                </div>
                <select
                  required
                  aria-label={s.name + '的负责教练'}
                  name="coachUserId"
                  defaultValue={
                    staff.some((p) => p.userId === s.coachUserId && !p.disabled) ? s.coachUserId : ''
                  }
                >
                  <option value="">选择在职教练</option>
                  <StaffOptions staff={staff} />
                </select>
                <button disabled={assignAction.busy}>重新分配</button>
              </form>
            </article>
          ))}
      </section>

      <section className="panel-surface">
        <h3>场馆品牌与默认周目标</h3>
        {brandAction.notice}
        <Brand gym={brand} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = Object.fromEntries(new FormData(event.currentTarget));
            saveWith(brandAction, 'settings', { ...data, defaultWeeklyGoal: Number(data.defaultWeeklyGoal) }, '已保存');
          }}
        >
          <label>
            场馆名称
            <input
              required
              name="name"
              value={brand.name}
              onChange={(e) => setBrand({ ...brand, name: e.target.value })}
            />
          </label>
          <label>
            Logo 地址
            <input
              name="logoUrl"
              value={brand.logoUrl}
              onChange={(e) => setBrand({ ...brand, logoUrl: e.target.value })}
            />
          </label>
          <label>
            场馆口号
            <input
              name="slogan"
              value={brand.slogan}
              onChange={(e) => setBrand({ ...brand, slogan: e.target.value })}
            />
          </label>
          <label>
            默认周目标
            <input
              name="defaultWeeklyGoal"
              required
              type="number"
              min={1}
              max={7}
              defaultValue={brand.defaultWeeklyGoal}
            />
          </label>
          <button disabled={brandAction.busy}>保存场馆设置</button>
        </form>
      </section>
    </>
  );
}
