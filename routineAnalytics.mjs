export function getWeekStart(dateString) {
  const date = new Date(dateString + 'T12:00:00Z');
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function summarizeRoutineWeek(tasks, weekStart, today) {
  const groups = new Map();
  const missedTasks = [];
  let scheduled = 0;
  let completed = 0;
  for (const task of tasks) {
    if (!task || !task.habit && !task.rep) continue;
    const due = typeof task.due === 'string' ? task.due : '';
    if (due < weekStart || due > today || !due) continue;
    const key = (task.list || 'main') + '::' + String(task.title || '').trim().toLocaleLowerCase();
    const group = groups.get(key) || { key, title: task.title || 'Untitled routine', scheduled: 0, completed: 0, missed: 0 };
    group.scheduled += 1;
    scheduled += 1;
    const doneThisWeek = typeof task.doneOn === 'string' && task.doneOn >= weekStart && task.doneOn <= today;
    if (doneThisWeek) {
      group.completed += 1;
      completed += 1;
    } else if (!task.doneOn && due < today) {
      group.missed += 1;
      missedTasks.push(task);
    }
    groups.set(key, group);
  }
  return {
    scheduled,
    completed,
    missed: missedTasks.length,
    groups: [...groups.values()].sort((a, b) => a.title.localeCompare(b.title)),
    missedTasks
  };
}
