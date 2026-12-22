/** Conta dias úteis num intervalo inclusivo, a partir de datas ISO sem conversões locais de fuso. */
export function countWorkingDays(start: string, end: string, holidays: ReadonlySet<string> = new Set()): number {
  const startTime = Date.parse(`${start}T00:00:00Z`);
  const endTime = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) return 0;

  let count = 0;
  for (let time = startTime; time <= endTime; time += 86_400_000) {
    const date = new Date(time);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !holidays.has(date.toISOString().slice(0, 10))) count += 1;
  }
  return count;
}
