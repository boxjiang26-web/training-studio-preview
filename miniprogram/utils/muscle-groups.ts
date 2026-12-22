export const MACRO_MUSCLE_GROUPS = ['胸', '背', '臀腿', '肩', '手臂', '核心'] as const;
export type MuscleGroup = typeof MACRO_MUSCLE_GROUPS[number] | '其他';

const musclesByGroup: Array<[MuscleGroup, RegExp]> = [
  ['胸', /胸/],
  ['臀腿', /臀|腿|股四头|股二头|腘绳|内收肌|胫骨前肌|腓肠|比目鱼|髋/],
  ['背', /背阔|上背|中背|斜方|菱形|大圆肌|^背(部|肌)?$/],
  ['肩', /肩|三角肌|颈/],
  ['手臂', /二头|三头|前臂|手臂|腕|肱肌/],
  ['核心', /核心|腹|下背|腰|竖脊/],
];

export function muscleGroupFor(name: string, muscles: readonly string[] | string = []): MuscleGroup {
  if (/卧推|俯卧撑|夹胸|推胸|双杠宽距臂屈伸/.test(name)) return '胸';
  if (/引体向上|划船|高位下拉|双力臂/.test(name)) return '背';
  if (/深蹲|硬拉|蹲起|臀推|弓步/.test(name)) return '臀腿';
  if (/推肩|侧平举|反向飞鸟/.test(name)) return '肩';
  if (/弯举|臂屈伸/.test(name)) return '手臂';
  if (/平板支撑|卷腹/.test(name)) return '核心';
  const tags = typeof muscles === 'string' ? muscles.split(/[，,、/\s]+/) : muscles;
  for (const [group, pattern] of musclesByGroup) {
    if (tags.some(tag => pattern.test(tag))) return group;
  }
  return '其他';
}
