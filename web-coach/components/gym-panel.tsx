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
  const { run, busy, notice } = useAction();
  function save(path: string, data: Record<string, unknown>, form?: HTMLFormElement) {
    run(async () => {
      await api('gym/' + path, data);
      form?.reset();
      await refresh();
    }, '已保存');
  }
  return (
    <>
      {notice}
      <section>
        <h3>场馆品牌与默认周目标</h3>
        <Brand gym={brand} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = Object.fromEntries(new FormData(event.currentTarget));
            save('settings', { ...data, defaultWeeklyGoal: Number(data.defaultWeeklyGoal) });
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
          <button disabled={busy}>保存场馆设置</button>
        </form>
      </section>
      <section>
        <h3>教练团队账号管理</h3>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            save('staff/create', Object.fromEntries(new FormData(form)), form);
          }}
        >
          <label>
            教职姓名
            <input name="displayName" required />
          </label>
          <label>
            登录账号
            <input name="username" required />
          </label>
          <label>
            手机号
            <input name="phone" type="tel" />
          </label>
          <label>
            初始密码
            <input name="password" type="password" autoComplete="new-password" required />
          </label>
          <label>
            角色
            <select name="role">
              <option value="coach">教练</option>
              <option value="gym_admin">馆长</option>
            </select>
          </label>
          <button disabled={busy}>创建账号</button>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            save('staff/attach', Object.fromEntries(new FormData(form)), form);
          }}
        >
          <label>
            关联已有教练账号或手机号
            <input name="identifier" required placeholder="输入已存在账号或手机号" />
          </label>
          <label>
            本馆角色
            <select name="role">
              <option value="coach">教练</option>
              <option value="gym_admin">馆长</option>
            </select>
          </label>
          <button className="alt" disabled={busy}>关联至本馆</button>
        </form>
        {staff.map((person) => (
          <article key={person.userId}>
            <div className="management-row">
              <div>
                <strong>{person.displayName}</strong> · {person.role === 'coach' ? '教练' : '馆长'}
                <small>
                  {person.username} {person.phone}
                </small>
              </div>
              <span className={person.disabled ? 'pill warn' : 'pill good'}>
                {person.disabled ? '已停用' : '在职'}
              </span>
              {person.userId !== me.user.id && !person.isSuperadmin && (
                <>
                  <button
                    className="alt"
                    disabled={busy}
                    onClick={() => {
                      if (!person.disabled && !confirm(`确认停用「${person.displayName}」的本馆权限？`)) return;
                      save('staff/status', { userId: person.userId, disabled: !person.disabled });
                    }}
                  >
                    {person.disabled ? '启用' : '停用'}
                  </button>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const form = event.currentTarget;
                      save(
                        'staff/reset-password',
                        { userId: person.userId, newPassword: new FormData(form).get('newPassword') },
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
                    <button disabled={busy}>重置密码</button>
                  </form>
                </>
              )}
            </div>
          </article>
        ))}
      </section>
      <section>
        <h3>学员归属分配与入馆码</h3>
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
                    save('students/reassign', { studentId: s.id, coachUserId });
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
                <button disabled={busy}>重新分配</button>
              </form>
            </article>
          ))}
      </section>
    </>
  );
}
