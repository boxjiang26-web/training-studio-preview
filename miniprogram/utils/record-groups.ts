import type { PRRecord } from './types';

export interface RecordGroup {
  exercise: string;
  records: PRRecord[];
}

export function groupRecords(records: PRRecord[]): RecordGroup[] {
  const groups = new Map<string, PRRecord[]>();
  const newest = [...records].sort((a, b) => b.day.localeCompare(a.day));
  for (const record of newest) {
    const group = groups.get(record.exercise);
    if (group) group.push(record);
    else groups.set(record.exercise, [record]);
  }
  return Array.from(groups, ([exercise, entries]) => ({ exercise, records: entries }));
}
