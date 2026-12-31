const min = [0, 0, 1, 1, 0];
const max = [59, 23, 31, 12, 6];

export function validateCron(expression) {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron 必须是五字段表达式');
  fields.forEach((field, index) => {
    for (const part of field.split(',')) {
      const match = /^(\*|\d+)(?:-(\d+))?(?:\/([1-9]\d*))?$/.exec(part);
      if (!match || (match[1] === '*' && match[2])) throw new Error('cron 字段无效');
      if (match[1] === '*') continue;
      const from = Number(match[1]), to = Number(match[2] || match[1]);
      if (from < min[index] || to < from || to > max[index]) throw new Error('cron 字段超出范围');
    }
  });
}

function fieldMatches(field, value, min, max) {
  for (const part of String(field).split(',')) {
    const [range, stepText] = part.split('/');
    const step = Math.max(1, Number(stepText || 1));
    let start = min, end = max;
    if (range !== '*') {
      if (range.includes('-')) [start, end] = range.split('-').map(Number);
      else start = end = Number(range);
    }
    if (value >= start && value <= end && (value - start) % step === 0) return true;
  }
  return false;
}

export function cronMatches(expression, date = new Date()) {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron 必须是五字段表达式');
  const values = [date.getUTCMinutes(), date.getUTCHours(), date.getUTCDate(), date.getUTCMonth() + 1, date.getUTCDay()];
  return fields.every((field, index) => fieldMatches(field, values[index], min[index], max[index]));
}

export function nextCronAt(expression, from = new Date()) {
  validateCron(expression);
  const value = new Date(from);
  value.setUTCSeconds(0, 0);
  value.setUTCMinutes(value.getUTCMinutes() + 1);
  for (let i = 0; i < 525600; i++) {
    if (cronMatches(expression, value)) return value;
    value.setUTCMinutes(value.getUTCMinutes() + 1);
  }
  throw new Error('cron 一年内没有可运行时间');
}
