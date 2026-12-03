import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jiti, source, theme, initTheme, plain } from './host.mjs';
import { join } from 'node:path';
const { calendarDay, sentTime, sentLabel, styledSentLabel } = await jiti.import(join(source, 'sent-metadata.ts'));

test('sourced Sent metadata shares formatting without inventing missing time', () => {
  const now = Date.UTC(2025, 0, 1, 12, 0), at = now - 60_000 + 7_123;
  for (const format of ['12h', '24h', 'relative']) {
    const expected = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: format === '12h' });
    assert.equal(sentTime(at, { timestamps: format }, now), expected);
    assert.equal(sentLabel(sentTime(at, { timestamps: format }, now)), ` ${expected} `, 'the time is the whole label');
    assert.doesNotMatch(expected, /:\d{2}:\d{2}/, 'no seconds in a message time');
    assert.doesNotMatch(expected, /\.123/);
  }
  const yesterday = at - 86_400_000;
  assert.match(sentTime(yesterday, { timestamps: '24h' }, now), /\d{2}:\d{2}/);
  assert.equal(sentTime(at, { timestamps: '24h' }, now, true), `${calendarDay(at)} ${new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}`);
  assert.equal(sentTime(undefined, { timestamps: '24h' }, now, true), '', 'no invented timestamp');
  for (const at of [undefined, NaN, -1]) {
    assert.equal(sentTime(at, undefined, now), '');
    assert.equal(sentLabel(sentTime(at, undefined, now)), '');
  }
});

test('user Sent metadata keeps user color while assistant metadata exactly matches the Tasks accent', () => {
  for (const appearance of ['light', 'dark']) {
    initTheme(appearance, false);
    const text = ' 12:00 ';
    const user = styledSentLabel(theme, '12:00', theme.colors.error, 'user');
    const matched = styledSentLabel(theme, '12:00', theme.colors.accent, 'matched');
    const quiet = styledSentLabel(theme, '12:00', theme.colors.accent, 'quiet');
    assert.equal(plain(user), text);
    assert.equal(plain(matched), text);
    assert.equal(matched, theme.style(text, { fg: theme.colors.accent, bold: true }));
    assert.notEqual(user, matched);
    assert.notEqual(quiet, matched);
    assert.equal(plain(styledSentLabel(theme, '12:00', theme.colors.error, 'user')), ' 12:00 ', 'no send glyph rides beside the time');
    assert.equal(styledSentLabel(theme, '', theme.colors.error, 'user'), '');
  }
});
