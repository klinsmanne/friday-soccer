// The calendar file behind "Add to calendar". It is a plain link, because phones open calendar files from a real
// address more reliably than ones made inside the page. The link is public, so it carries only the two times.
const stamp = (sec) => new Date(sec * 1000).toISOString().replace(/[-:]|\.\d{3}/g, '');

export function calendarFile(params, site, nowSec = Math.floor(Date.now() / 1000)) {
  const start = Number(params.get('start')), end = Number(params.get('end'));
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (end <= start || end - start > 6 * 3600 || Math.abs(start - nowSec) > 366 * 86400) return null;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Midwest FC//Sign-ups//EN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:game-${start}@midwestfc`, `DTSTAMP:${stamp(nowSec)}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
    'SUMMARY:Midwest FC soccer', 'DESCRIPTION:Open the app for the place and any changes.', `URL:${site}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Midwest FC soccer', 'TRIGGER:-PT2H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
