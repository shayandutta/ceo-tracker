// Timezone helpers without any library.

export function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: p.weekday, // Mon, Tue, ...
  };
}

// UTC instant of 00:00 today in the given timezone.
export function startOfDayUtc(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMs = asUtc - Math.floor(date.getTime() / 1000) * 1000;
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - offsetMs);
}

// First 15-minute send tick (cron */15) at or after `now` that is inside the window on `tz`'s clock. ISO or null.
export function nextOpen(settings, tz = settings.timezone, now = new Date()) {
  let t = Math.ceil(now.getTime() / 9e5) * 9e5;
  for (let i = 0; i < 8 * 96; i++, t += 9e5) if (windowState(settings, new Date(t), tz).inWindow) return new Date(t).toISOString();
  return null;
}

// tz: whose clock to check (default the sending time zone; per-recipient sending passes the founder's).
export function windowState(settings, now = new Date(), tz = settings.timezone) {
  const p = zonedParts(now, tz);
  const weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  const minutes = p.hour * 60 + p.minute;
  const start = settings.window_start * 60;
  const end = settings.window_end * 60;
  const inWindow = minutes >= start && minutes < end && !(settings.weekdays_only && weekend);
  return { inWindow, minutesLeft: inWindow ? end - minutes : 0, local: p };
}
