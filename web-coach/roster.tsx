import React from 'react';
import type { Student } from '../shared/types';

interface RosterProps {
  students: Student[];
  sid: number;
  choose: (studentId: number) => void;
}

export function Roster({ students, sid, choose }: RosterProps) {
  const sorted = [...students].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id - b.id);
  return (
    <div className="roster">
      <label>
        当前学员
        <select aria-label="当前学员" value={sid} onChange={(event) => choose(Number(event.target.value))}>
          {sorted.map((student, index) => {
            const duplicate =
              sorted[index - 1]?.name === student.name || sorted[index + 1]?.name === student.name;
            return (
              <option key={student.id} value={student.id}>
                {student.name}
                {student.isSubstitute ? '（代课）' : ''}
                {duplicate ? ' · #' + student.id : ''}
              </option>
            );
          })}
        </select>
      </label>
    </div>
  );
}
