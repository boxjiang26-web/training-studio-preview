import React, { useEffect, useRef, useState } from 'react';
import type { BindCode, Gym, GymStaff } from '../../shared/types';
import { api } from '../api';

interface SegmentProps<T extends string | number> {
  label: string;
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (value: T) => void;
}

export function Segments<T extends string | number>({ label, options, value, onChange }: SegmentProps<T>) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map(([key, title]) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {title}
        </button>
      ))}
    </div>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function run(action: () => Promise<void>, success = '') {
    setBusy(true);
    setMessage('');
    try {
      await action();
      setMessage(success);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, notice: message && <output role="status">{message}</output> };
}

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog className="desk" aria-label={title} ref={ref} onCancel={close}>
      <div className="deskhead">
        <h2>{title}</h2>
        <button className="alt" onClick={close}>
          关闭
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Brand({ gym }: { gym?: Pick<Gym, 'name' | 'slogan' | 'logoUrl'> }) {
  const [failed, setFailed] = useState('');
  return (
    <div className="brand">
      {gym?.logoUrl && failed !== gym.logoUrl ? (
        <img alt="" referrerPolicy="no-referrer" src={gym.logoUrl} onError={() => setFailed(gym.logoUrl)} />
      ) : !gym ? (
        <img alt="Bodywork" src="/icon.png" />
      ) : (
        <b>{gym.name.slice(0, 1) || 'B'}</b>
      )}
      <div>
        <strong>{gym?.name || 'Bodywork'}</strong>
        <small>{gym?.slogan || '训练工作台'}</small>
      </div>
    </div>
  );
}

export function StaffOptions({ staff }: { staff: GymStaff[] }) {
  return (
    <>
      {staff
        .filter((person) => !person.disabled)
        .map((person) => (
          <option key={person.userId} value={person.userId}>
            {person.displayName} · {person.username}
          </option>
        ))}
    </>
  );
}

export function CodeButton({
  student,
  coachUserId,
  label,
}: {
  student?: number;
  coachUserId?: number;
  label: string;
}) {
  const [issued, setIssued] = useState<BindCode>();
  const { busy, run, notice } = useAction();
  return (
    <div className="code-box">
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          run(async () => {
            setIssued(
              await api<BindCode>(
                student ? 'coach/student/bind-code' : 'coach/gym-join-code',
                student ? { student } : { coachUserId },
              ),
            );
          })
        }
      >
        {label}
      </button>
      {issued && (
        <output>
          <strong>{issued.code}</strong>
          <small>
            {student ? '7 天内一次有效' : '7 天内可多人使用'} · 至{' '}
            {new Date(issued.expiresAt).toLocaleString('zh-CN')}
          </small>
          <button
            type="button"
            className="alt"
            onClick={() =>
              run(async () => {
                if (!navigator.clipboard) throw new Error('请手动复制上方数字');
                await navigator.clipboard.writeText(issued.code);
              }, '已复制')
            }
          >
            复制{student ? '绑定码' : '入馆码'}
          </button>
        </output>
      )}
      {notice}
    </div>
  );
}

export function PasswordForm() {
  const { busy, run, notice } = useAction();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        run(async () => {
          await api('auth/coach/change-password', Object.fromEntries(new FormData(form)));
          form.reset();
        }, '密码已修改');
      }}
    >
      <label>
        当前密码
        <input required type="password" name="currentPassword" autoComplete="current-password" />
      </label>
      <label>
        新密码
        <input required type="password" name="newPassword" autoComplete="new-password" />
      </label>
      <button disabled={busy}>确认修改</button>
      {notice}
    </form>
  );
}
