import React, { useEffect, useRef, useState } from 'react';
import type { ActiveBindCode, BindCode, Gym, GymStaff } from '../../shared/types';
import { api } from '../api';
import { IconClose } from './icons';

interface SegmentProps<T extends string | number> {
  label: string;
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (value: T) => void;
}

export function Segments<T extends string | number>({ label, options, value, onChange }: SegmentProps<T>) {
  const activeIdx = Math.max(0, options.findIndex(([key]) => key === value));
  return (
    <div
      className="segments"
      role="group"
      aria-label={label}
      style={{ '--seg-count': options.length, '--seg-index': activeIdx } as React.CSSProperties}
    >
      <span className="segments-thumb" aria-hidden="true" />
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
  variant = 'dialog',
  closeLabel = '关闭',
  children,
}: {
  title: string;
  close: () => void;
  variant?: 'dialog' | 'drawer';
  closeLabel?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.showModal();
    return () => {
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) {
        requestAnimationFrame(() => trigger.focus());
      }
    };
  }, []);

  return (
    <dialog
      className={variant === 'drawer' ? 'desk drawer' : 'desk'}
      aria-label={title}
      ref={ref}
      onCancel={close}
    >
      <div className="deskhead">
        <h2>{title}</h2>
        <button type="button" className="alt icon-only-btn" aria-label={closeLabel} onClick={close}>
          <IconClose size={16} />
          <span>{closeLabel}</span>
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

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const input = document.createElement('textarea');
  input.value = text;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  input.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(input);
  if (!ok) throw new Error('请手动复制上方数字');
}

export function CodeButton({
  student,
  coachUserId,
  label,
  initialCode,
}: {
  student?: number;
  coachUserId?: number;
  label: string;
  initialCode?: ActiveBindCode | null;
}) {
  const [issued, setIssued] = useState<ActiveBindCode | undefined>(initialCode || undefined);
  const fresh = useRef(false);
  const { busy, run, notice } = useAction();

  useEffect(() => {
    if (initialCode) {
      fresh.current = false;
      setIssued((prev) =>
        prev && prev.expiresAt >= initialCode.expiresAt ? prev : initialCode,
      );
      return;
    }
    // The server reports no active code: drop the stale display, but never wipe
    // a code this page just generated before the next refresh catches up.
    setIssued((prev) => (prev && fresh.current && prev.expiresAt > Date.now() ? prev : undefined));
  }, [initialCode?.code, initialCode?.expiresAt]);

  const active = issued && issued.expiresAt > Date.now() ? issued : undefined;
  const buttonLabel = student && active ? '重新生成 6 位绑定码' : label;

  return (
    <div className="code-box">
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const next = await api<BindCode>(
              student ? 'coach/student/bind-code' : 'coach/gym-join-code',
              student ? { student } : { coachUserId },
            );
            fresh.current = true;
            setIssued({ code: next.code, expiresAt: next.expiresAt });
          })
        }
      >
        {buttonLabel}
      </button>
      {active && (
        <output>
          <strong>{active.code}</strong>
          <small>
            {student ? '7 天内一次有效（刷新不消失，重发旧码留 5 分钟宽限）' : '7 天内可多人使用'} · 至{' '}
            {new Date(active.expiresAt).toLocaleString('zh-CN')}
          </small>
          <button
            type="button"
            className="alt"
            onClick={() =>
              run(async () => {
                await copyText(active.code);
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
