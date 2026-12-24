// The weekly match hour: the right instant in every week, across clock changes, and what goes to a calendar.
//   node test/online/match_hour_test.js
const fs = require('fs'), path = require('path');
const win = { }; new Function('window', 'supabase', fs.readFileSync(path.join(__dirname, '..', '..', 'online.js'), 'utf8'))(win, undefined); const JP = win.JPOnline;
let bad = 0; const is = (what, got, want) => { const ok = JSON.stringify(got) == JSON.stringify(want); if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + what + (ok ? '' : ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want))); };
const at = s => Date.parse(s), show = m => [ new Date(m.start).toISOString().slice(0, 16), m.on ];
is('Thursday in winter: Sunday 8 PM Eastern', show(JP.matchHour(at('2026-12-24T22:00Z'))), [ '2026-12-28T01:00', false ]);
is('ten minutes in: on now', show(JP.matchHour(at('2026-12-28T01:10Z'))), [ '2026-12-28T01:00', true ]);
is('the minute it ends: next week', show(JP.matchHour(at('2026-12-28T02:00Z'))), [ '2027-01-04T01:00', false ]);
is('the day the clocks go forward', show(JP.matchHour(at('2027-03-14T12:00Z'))), [ '2027-03-15T00:00', false ]);
is('the week before that', show(JP.matchHour(at('2027-03-05T12:00Z'))), [ '2027-03-08T01:00', false ]);
is('the day the clocks go back', show(JP.matchHour(at('2027-11-07T12:00Z'))), [ '2027-11-08T01:00', false ]);
let t = at('2026-12-24T00:00Z'), n = 0, seen = new Set();
for (let i = 0; i < 24 * 366; i++) { const m = JP.matchHour(t + i * 3600e3); if (!m || m.end <= t + i * 3600e3 || m.start - (t + i * 3600e3) > 7.05 * 864e5) n++; seen.add(m.start); }
is('every hour of a year has one within a week', [ n, seen.size >= 52 && seen.size <= 54 ], [ 0, true ]);
const g = new URL(JP.matchHourGoogle(at('2026-12-24T22:00Z')));
is('Google Calendar link', [ g.host, g.searchParams.get('dates'), g.searchParams.get('ctz'), g.searchParams.get('recur') ], [ 'calendar.google.com', '20261227T200000/20261227T210000', 'America/New_York', 'RRULE:FREQ=WEEKLY;BYDAY=SU' ]);
const ics = JP.matchHourIcs(at('2026-12-24T22:00Z')).split('\r\n');
is('calendar file', [ ics[0], ics.includes('DTSTART;TZID=America/New_York:20261227T200000'), ics.includes('RRULE:FREQ=WEEKLY;BYDAY=SU'), ics.some(l => /DESCRIPTION:.*Live\\, then/.test(l)), Math.max(...ics.map(l => l.length)) <= 120 ], [ 'BEGIN:VCALENDAR', true, true, true, true ]);
JP.setMatchHour({ day: 3, hour: 19, minutes: 90, tz: 'America/Chicago' });
is('moved by the service', show(JP.matchHour(at('2026-12-24T22:00Z'))), [ '2026-12-31T01:00', false ]);
for (const junk of [ null, 'x', { day: 9, hour: 1, minutes: 60, tz: 'UTC' }, { day: 1, hour: 1, minutes: 60, tz: 'Nowhere/Land' }, { day: 1, hour: 1, minutes: 60 } ]) JP.setMatchHour(junk);
is('nonsense from the service is ignored', show(JP.matchHour(at('2026-12-24T22:00Z'))), [ '2026-12-31T01:00', false ]);
console.log(bad ? bad + ' FAILED' : 'match hour: ok'); process.exit(bad ? 1 : 0);
