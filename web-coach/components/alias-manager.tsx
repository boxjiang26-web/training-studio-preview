import React, { useEffect, useRef, useState } from 'react';
import type { AliasBinding, AliasPreview, AliasScope, ApiClient } from '../../shared/types';

interface AliasManagerProps {
  api: ApiClient;
  studentId?: number;
  knownExercises: string[];
  onChanged?: () => void;
}

export function AliasManager({ api, studentId, knownExercises, onChanged }: AliasManagerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<AliasScope>('exercise');
  const [aliases, setAliases] = useState<AliasBinding[]>([]);
  const [aliasName, setAliasName] = useState('');
  const [canonicalName, setCanonicalName] = useState('');
  const [preview, setPreview] = useState<AliasPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function loadAliases() {
    const res = await api<{ aliases: AliasBinding[] }>('coach/aliases');
    setAliases(res.aliases);
  }

  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    setNotice('');
    setError('');
    setPreview(null);
    loadAliases().catch((err: Error) => setError(err.message));
  }, [open]);

  async function runPreview() {
    if (!aliasName.trim() || !canonicalName.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const qs = new URLSearchParams({
        scope,
        aliasName: aliasName.trim(),
        canonicalName: canonicalName.trim(),
        ...(studentId ? { student: String(studentId) } : {}),
      });
      const res = await api<AliasPreview>('coach/aliases/preview?' + qs.toString());
      setPreview(res);
    } catch (err) {
      setError((err as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  async function confirmBind() {
    if (!preview?.compatible) return;
    setBusy(true);
    setError('');
    try {
      await api('coach/aliases/set', {
        scope,
        aliasName: aliasName.trim(),
        canonicalName: canonicalName.trim(),
        ...(studentId ? { student: studentId } : {}),
      });
      setAliasName('');
      setCanonicalName('');
      setPreview(null);
      await loadAliases();
      setNotice('别名已确认绑定；原始记录未被改写，随时可解除还原。');
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeAlias(row: AliasBinding) {
    if (!window.confirm(`解除别名「${row.aliasName} → ${row.canonicalName}」？解除后恢复独立统计。`)) return;
    setBusy(true);
    setError('');
    try {
      await api('coach/aliases/delete', { scope: row.scope, aliasName: row.aliasName });
      await loadAliases();
      setNotice('已解除别名映射');
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const filteredAliases = aliases.filter((item) => item.scope === scope);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        别名管理
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk"
          aria-label="动作与测评别名管理"
          onCancel={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="deskhead">
            <h2>本馆动作与测评别名</h2>
            <button type="button" className="alt" disabled={busy} onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>

          <p>
            仅对本馆生效：系统绝不自动合并相近名称，也不改写历史原始记录。确认绑定前请先预览两边最近实绩；不同单位或不同测试条件禁止合并，随时可解除还原。
          </p>

          <nav>
            <button
              type="button"
              aria-pressed={scope === 'exercise'}
              onClick={() => {
                setScope('exercise');
                setPreview(null);
                setError('');
              }}
            >
              训练动作别名
            </button>
            <button
              type="button"
              aria-pressed={scope === 'assessment'}
              onClick={() => {
                setScope('assessment');
                setPreview(null);
                setError('');
              }}
            >
              专项测评别名
            </button>
          </nav>

          <div className="editor-row" style={{ marginTop: 10 }}>
            <label>
              别名（历史或简称叫法）
              <input
                aria-label="别名名称"
                list={scope === 'exercise' ? 'alias-known-exercises' : undefined}
                placeholder={scope === 'exercise' ? '如 高脚杯' : '如 摸高跳'}
                value={aliasName}
                onChange={(e) => {
                  setAliasName(e.target.value);
                  setPreview(null);
                }}
              />
            </label>
            <label>
              规范名（归并目标）
              <input
                aria-label="规范名称"
                list={scope === 'exercise' ? 'alias-known-exercises' : undefined}
                placeholder={scope === 'exercise' ? '如 哑铃高脚杯深蹲' : '如 纵跳'}
                value={canonicalName}
                onChange={(e) => {
                  setCanonicalName(e.target.value);
                  setPreview(null);
                }}
              />
            </label>
            <datalist id="alias-known-exercises">
              {knownExercises.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <button
              type="button"
              className="alt"
              disabled={busy || !aliasName.trim() || !canonicalName.trim()}
              onClick={() => void runPreview()}
            >
              预览实绩与冲突
            </button>
          </div>

          {preview && (
            <div className="crud-box" style={{ marginTop: 10 }}>
              <div className="alias-compare">
                <div>
                  <strong>别名：{preview.alias.name}</strong>
                  <small>单位：{preview.alias.units.join('、') || '暂无记录'}</small>
                  <small>
                    最近实绩：
                    {preview.alias.latest?.display || preview.alias.gymLatest?.display || '暂无'}
                  </small>
                </div>
                <div>
                  <strong>规范名：{preview.canonical.name}</strong>
                  <small>单位：{preview.canonical.units.join('、') || '暂无记录'}</small>
                  <small>
                    最近实绩：
                    {preview.canonical.latest?.display || preview.canonical.gymLatest?.display || '暂无'}
                  </small>
                </div>
              </div>
              {preview.compatible ? (
                <button type="button" disabled={busy} onClick={() => void confirmBind()}>
                  确认绑定别名（可逆）
                </button>
              ) : (
                <aside role="alert">{preview.reason || '单位冲突或规则不允许绑定'}</aside>
              )}
            </div>
          )}

          {error && <aside role="alert">{error}</aside>}
          {notice && <output role="status" className="status-banner">{notice}</output>}

          <h3 style={{ marginTop: 14 }}>
            当前已绑定（{scope === 'exercise' ? '训练动作' : '专项测评'} · {filteredAliases.length}）
          </h3>
          {!filteredAliases.length ? (
            <p>暂无已绑定的别名。</p>
          ) : (
            <div className="candidate-list">
              {filteredAliases.map((row) => (
                <div key={row.scope + ':' + row.aliasName} className="record-toolbar crud-box">
                  <span>
                    <strong>{row.aliasName}</strong> → {row.canonicalName}
                  </span>
                  <button type="button" className="danger" disabled={busy} onClick={() => void removeAlias(row)}>
                    解除别名
                  </button>
                </div>
              ))}
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
