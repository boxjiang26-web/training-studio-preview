import React from 'react';
import type { PRRecord } from '../../shared/types';

export const metricNames: Record<PRRecord['kind'], string> = {
  e1rm: '预估 1RM',
  max_weight: '最大重量',
  max_reps: '最多次数',
  max_duration: '最长时间',
};

export function PersonalRecord({ record }: { record: PRRecord }) {
  return (
    <>
      <span className="record-head">
        <strong>{record.exercise}</strong>
        <span className="pill good">
          {record.delta == null ? '首次记录' : `+${record.delta} ${record.unit}`}
        </span>
      </span>
      <span>
        {metricNames[record.kind]} ·{' '}
        <b>
          {record.value} {record.unit}
        </b>
      </span>
      <small>{record.day}</small>
    </>
  );
}
