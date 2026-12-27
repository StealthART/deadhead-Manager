export function snapDropTime(hour, offsetY, height = 64, interval = 15) {
  const safeHour = Math.max(0, Math.min(23, Math.trunc(Number(hour) || 0)));
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 64;
  const safeInterval = Number.isFinite(interval) && interval > 0 ? interval : 15;
  const offset = Math.max(0, Math.min(safeHeight, Number(offsetY) || 0));
  const minute = Math.min(60 - safeInterval, Math.max(0, Math.round((offset / safeHeight * 60) / safeInterval) * safeInterval));
  return String(safeHour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
}
