export const DEFAULT_POMODORO = Object.freeze({ work: 25, shortBreak: 5, longBreak: 15, longBreakEvery: 4 });

export function normalizePomodoroSettings(value = {}) {
  const clamp = (input, fallback, max = 180) => {
    const number = Number(input);
    return Number.isFinite(number) ? Math.min(max, Math.max(1, Math.round(number))) : fallback;
  };
  return {
    work: clamp(value.work, DEFAULT_POMODORO.work),
    shortBreak: clamp(value.shortBreak, DEFAULT_POMODORO.shortBreak),
    longBreak: clamp(value.longBreak, DEFAULT_POMODORO.longBreak),
    longBreakEvery: clamp(value.longBreakEvery, DEFAULT_POMODORO.longBreakEvery, 12)
  };
}

export function pomodoroDurationSeconds(phase, settings) {
  const config = normalizePomodoroSettings(settings);
  if (phase === 'work') return config.work * 60;
  if (phase === 'longBreak') return config.longBreak * 60;
  return config.shortBreak * 60;
}

export function nextPomodoroPhase(completedWorkSessions, settings) {
  const config = normalizePomodoroSettings(settings);
  const count = Math.max(0, Math.floor(Number(completedWorkSessions) || 0));
  return count > 0 && count % config.longBreakEvery === 0 ? 'longBreak' : 'break';
}
