import React, { useMemo, useRef } from 'react';
import type { Student } from '../shared/types';
import { IconCheck, IconClose } from './components/icons';

interface RosterProps {
  students: Student[];
  sid: number;
  query: string;
  setQuery: (query: string) => void;
  choose: (studentId: number) => void;
}

export function Roster({ students, sid, query, setQuery, choose }: RosterProps) {
  const search = useRef<HTMLInputElement>(null);
  const choices = useMemo(() => {
    const sorted = [...students].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id - b.id);
    return sorted.map((student, index) => {
      const duplicate =
        sorted[index - 1]?.name === student.name || sorted[index + 1]?.name === student.name;
      const name = student.name + (duplicate ? ' · #' + student.id : '');
      return { student, name };
    });
  }, [students]);
  const needle = query.trim().toLowerCase();
  const matches = choices.filter(({ student }) =>
    (student.name + ' #' + student.id).toLowerCase().includes(needle),
  );

  return (
    <div className="roster">
      {choices.length > 0 && (
        <div className="roster-browser">
          <div className="roster-search">
            <input
              ref={search}
              aria-label="搜索学员姓名或编号"
              placeholder="搜索姓名或编号"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label="清空学员搜索"
                onClick={() => {
                  setQuery('');
                  search.current?.focus();
                }}
              >
                <IconClose />
              </button>
            )}
          </div>
          <div className="roster-matches" role="group" aria-label="匹配的学员">
            {!matches.length && <small role="status">没有匹配的学员，当前选择已保留。</small>}
            {matches.map(({ student, name }) => (
              <button
                key={student.id}
                type="button"
                aria-pressed={student.id === sid}
                onClick={() => choose(student.id)}
              >
                <span>
                  <b>{name}</b>
                  {(student.profile?.goalTags ?? []).map((tag) => (
                    <span key={tag} className="goal-tag-chip">{tag}</span>
                  ))}
                  {student.profile?.primaryGoal && (
                    <small className="goal-note-inline" title={student.profile.primaryGoal}>
                      {student.profile.primaryGoal}
                    </small>
                  )}
                  {student.isSubstitute && <small>协管</small>}
                  {student.profile?.isMinor && <small>未成年</small>}
                </span>
                {student.id === sid ? <IconCheck size={18} /> : <small>{student.coachName}</small>}
              </button>
            ))}
          </div>
        </div>
      )}
      <label>
        当前学员
        <select aria-label="当前学员" value={sid} onChange={(event) => choose(Number(event.target.value))}>
          {choices.map(({ student, name }) => (
            <option key={student.id} value={student.id}>
              {name}
              {student.isSubstitute ? '（协管）' : ''}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
