import React, { useEffect, useState } from 'react';
import type { Gym } from '../../shared/types';
import { api } from '../api';
import { beforeIdentityChange } from './day-editor';
import { useAction } from './controls';

interface GymRow extends Gym {
  staffCount: number;
  studentCount: number;
}

export async function switchGym(gymId: number) {
  await beforeIdentityChange(() => api('auth/coach/switch-gym', { gymId }));
}

export function AdminPanel({ activeGymId }: { activeGymId?: number }) {
  const [gyms, setGyms] = useState<GymRow[]>([]);
  const { run, busy, notice } = useAction();
  async function refresh() {
    setGyms((await api<{ gyms: GymRow[] }>('admin/gyms')).gyms);
  }
  useEffect(() => {
    run(refresh);
  }, []);
  return (
    <>
      {!activeGymId && <h1>平台管理</h1>}
      <section className="panel-surface">
        <h2>开通场馆</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            run(async () => {
              await api('admin/gyms', Object.fromEntries(new FormData(form)));
              form.reset();
              await refresh();
            }, '场馆与首位馆长已创建');
          }}
        >
          <label>
            场馆名称
            <input name="name" required />
          </label>
          <label>
            场馆标识 slug
            <input name="slug" required />
          </label>
          <label>
            场馆口号
            <input name="slogan" />
          </label>
          <h3>首位馆长</h3>
          <label>
            馆长姓名
            <input required name="adminDisplayName" />
          </label>
          <label>
            馆长账号
            <input required name="adminUsername" />
          </label>
          <label>
            馆长手机号
            <input type="tel" name="adminPhone" />
          </label>
          <label>
            馆长密码
            <input required name="adminPassword" type="password" autoComplete="new-password" />
          </label>
          <button disabled={busy}>创建场馆</button>
        </form>
      </section>
      {notice}
      <section className="panel-surface">
        <h2>全部场馆 · {gyms.length}</h2>
        {gyms.map((gym) => {
          const active = gym.status === 'active';
          return (
            <article key={gym.id} className="management-row">
              <div>
                <strong>{gym.name}</strong> · {gym.slug}
                <small>{gym.slogan}</small>
              </div>
              <span>
                教职 {gym.staffCount} · 学员 {gym.studentCount}
              </span>
              <span className={active ? 'pill good' : 'pill warn'}>{active ? '运营中' : '已停用'}</span>
              <button
                className="alt"
                disabled={busy}
                onClick={() => {
                  if (active && !confirm(`确认停用场馆「${gym.name}」？停用后该馆成员将无法访问本馆。`)) return;
                  run(async () => {
                    await api('admin/gyms/status', {
                      gymId: gym.id,
                      status: active ? 'suspended' : 'active',
                    });
                    if (active && activeGymId === gym.id) location.reload();
                    else await refresh();
                  });
                }}
              >
                {active ? '停用场馆' : '启用场馆'}
              </button>
              <button
                disabled={!active || busy || activeGymId === gym.id}
                onClick={() => run(() => switchGym(gym.id))}
              >
                {activeGymId === gym.id ? '当前场馆' : '进入场馆'}
              </button>
            </article>
          );
        })}
      </section>
    </>
  );
}
