import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  chosenText, editText, isoWeek, localSummary, markLikeOnly, markPosted, parseContent, peopleStats, pendingDrafts,
  postedHistory, publications, queueRequest, setPersonDate, skipItem, textLength, weekProgress, wordCount, xLength,
} from '../js/content-data.js';
import { contentRequest, normalizeRequest, routinePayload } from '../js/routine.js';

const fixture = readFileSync(new URL('../fixtures/lab/content.json', import.meta.url), 'utf8');
const AT = '2030-01-15T11:00';
const item = (text, id) => parseContent(text).items.find(entry => entry.id === id);

test('parseContent fills missing lists and rejects wrong shapes', () => {
  const data = parseContent('{"channels":[]}');
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.summary, { date: null, text: '' });
  assert.throws(() => parseContent('[]'), TypeError);
  assert.throws(() => parseContent('{"items":{}}'), TypeError);
});

test('ISO weeks start on Monday and cross year boundaries', () => {
  assert.deepEqual(isoWeek('2030-01-15'), { year: 2030, week: 3, start: '2030-01-14', end: '2030-01-20' });
  assert.equal(isoWeek('2030-01-20').start, '2030-01-14'); // Sunday stays in the same week
  assert.equal(isoWeek('2030-01-21').start, '2030-01-21'); // Monday starts the next one
  assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53, start: '2026-12-28', end: '2027-01-03' });
  assert.throws(() => isoWeek('15.01.2030'), TypeError);
});

test('markPosted stores the chosen variant and a valid URL only', () => {
  const next = markPosted(fixture, 'ci-1894500001', { variant: 1, postedUrl: 'https://example.com/p' }, AT);
  const posted = item(next, 'ci-1894500001');
  assert.equal(posted.status, 'posted');
  assert.equal(posted.text, 'Second sample comment that asks a precise question?');
  assert.equal(posted.posted_url, 'https://example.com/p');
  assert.equal(posted.updated, AT);
  const own = item(markPosted(fixture, 'ci-1894500001', { text: '  Mine  ', postedUrl: 'javascript:alert(1)' }, AT), 'ci-1894500001');
  assert.equal(own.text, 'Mine');
  assert.equal(own.posted_url, undefined);
  assert.equal(next.endsWith('\n'), true);
});

test('closed items are left alone and unknown ids throw', () => {
  assert.equal(markPosted(fixture, 'ci-1894400001', {}, AT), fixture);
  assert.equal(skipItem(fixture, 'ci-1894300007', AT), fixture);
  assert.throws(() => skipItem(fixture, 'ci-404', AT), /Unknown content item/);
});

test('markLikeOnly turns a drafted comment into a posted like and keeps the draft in note', () => {
  const liked = item(markLikeOnly(fixture, 'ci-1894500001', AT), 'ci-1894500001');
  assert.equal(liked.kind, 'like');
  assert.equal(liked.status, 'posted');
  assert.equal(liked.text, '');
  assert.equal(liked.note, 'First sample comment with one clear point.');
});

test('skipItem and editText', () => {
  assert.equal(item(skipItem(fixture, 'ci-1894500002', AT), 'ci-1894500002').status, 'skipped');
  const edited = editText(fixture, 'ci-1894500002', ' New text ', AT);
  assert.equal(item(edited, 'ci-1894500002').text, 'New text');
  assert.equal(chosenText(item(edited, 'ci-1894500002')), 'New text');
  assert.equal(item(editText(fixture, 'ci-1894400001', 'Fixed typo', AT), 'ci-1894400001').text, 'Fixed typo');
  assert.equal(editText(fixture, 'ci-1894300007', 'x', AT), fixture);
});

test('setPersonDate records invites once and accepting implies an invite', () => {
  const invited = setPersonDate(fixture, 'pp-alex-sample', 'invite_sent', '2030-01-15');
  assert.equal(parseContent(invited).people[0].invite_sent, '2030-01-15');
  assert.equal(setPersonDate(invited, 'pp-alex-sample', 'invite_sent', '2030-01-16'), invited);
  const accepted = parseContent(setPersonDate(fixture, 'pp-drew-demo', 'accepted', '2030-01-15')).people[3];
  assert.deepEqual([accepted.invite_sent, accepted.accepted], ['2030-01-15', '2030-01-15']);
  assert.throws(() => setPersonDate(fixture, 'pp-alex-sample', 'name', '2030-01-15'), TypeError);
  assert.throws(() => setPersonDate(fixture, 'pp-alex-sample', 'accepted', 'today'), TypeError);
  assert.throws(() => setPersonDate(fixture, 'pp-nobody', 'accepted', '2030-01-15'), /Unknown person/);
});

test('queueRequest adds unique pending requests and skips duplicates', () => {
  const at = new Date(1894500100 * 1000);
  const queued = queueRequest(fixture, { command: 'summary' }, at, AT);
  const request = parseContent(queued).requests.at(-1);
  assert.deepEqual(request, { id: 'cr-18945001001', command: 'summary', channel: null, topic: '', status: 'pending', created: AT, done_at: null });
  assert.equal(queueRequest(fixture, { command: 'comments', channel: 'linkedin' }, at, AT), fixture);
  assert.throws(() => queueRequest(fixture, { command: 'publish' }, at, AT), TypeError);
  assert.throws(() => queueRequest(fixture, { command: 'post', channel: 'Bad Channel' }, at, AT), TypeError);
  assert.throws(() => queueRequest(fixture, { command: 'post', channel: 'tiktok' }, at, AT), /Unknown channel/);
});

test('weekProgress counts posted items of the ISO week against targets', () => {
  const data = parseContent(fixture);
  const progress = weekProgress(data, '2030-01-15');
  assert.deepEqual(progress.map(entry => entry.channel.id), ['x-sample', 'linkedin']);
  const linkedin = Object.fromEntries(progress[1].kinds.map(entry => [entry.kind, [entry.done, entry.target]]));
  assert.deepEqual(linkedin, { post: [0, 2], comment: [3, 15], like: [3, 10] });
  assert.deepEqual(weekProgress(data, '2030-01-15', 'x-sample')[0].kinds.map(entry => [entry.kind, entry.done]),
    [['card', 1], ['reply', 0]]);
});

test('drafts, publications, people and history', () => {
  const data = parseContent(fixture);
  assert.deepEqual(pendingDrafts(data).map(entry => entry.id), ['ci-1894500002', 'ci-1894500003', 'ci-1894500001']);
  assert.deepEqual(pendingDrafts(data, 'linkedin').map(entry => entry.id), ['ci-1894500001']);
  const pubs = publications(data);
  assert.deepEqual(pubs.idea.map(entry => entry.id), ['ci-1894500004']);
  assert.deepEqual(pubs.posted.map(entry => entry.id), ['ci-1894300006']);
  const people = Object.fromEntries(peopleStats(data).map(entry => [entry.person.id, entry]));
  assert.equal(people['pp-alex-sample'].interactions, 8);
  assert.equal(people['pp-alex-sample'].comments, 5);
  assert.equal(people['pp-alex-sample'].due, true);
  assert.equal(people['pp-alex-sample'].last, '2030-01-14');
  assert.equal(people['pp-blake-example'].comments, 3);
  assert.equal(people['pp-blake-example'].close, true);
  assert.equal(people['pp-casey-test'].due, false);
  // Likes are interactions, but likes alone never make an invite due or close.
  assert.equal(people['pp-drew-demo'].interactions, 5);
  assert.equal(people['pp-drew-demo'].comments, 0);
  assert.deepEqual([people['pp-drew-demo'].due, people['pp-drew-demo'].close], [false, false]);
  const days = postedHistory(data);
  assert.equal(days[0].date, '2030-01-15');
  assert.deepEqual(postedHistory(data, null, 'gateway').flatMap(day => day.items.map(entry => entry.id)), ['ci-1894300006']);
  assert.equal(postedHistory(data, null, 'blake').flatMap(day => day.items).length, 4);
});

test('localSummary', () => {
  const summary = localSummary(parseContent(fixture), '2030-01-15');
  assert.deepEqual(summary, { posted: { 'x-sample': 1, linkedin: 6 }, drafts: 3, due: ['Alex Sample'], close: ['Blake Example'], requests: 1 });
});

test('lengths: X weighted characters and LinkedIn words', () => {
  assert.equal(xLength('abc'), 3);
  assert.equal(xLength('see example.com now'), 'see  now'.length + 23);
  assert.equal(xLength('https://example.com/a?b=1'), 23);
  assert.equal(xLength('patch config.php'), 'patch '.length + 23);
  assert.equal(xLength('日本'), 4);
  assert.equal(wordCount('  one two\nthree '), 3);
  assert.deepEqual(textLength('x', 'hi'), { unit: 'chars', value: 2 });
  assert.deepEqual(textLength('linkedin', 'hi there'), { unit: 'words', value: 2 });
});

test('routine accepts only the three content commands', () => {
  assert.equal(normalizeRequest('контент - summary'), 'content: summary');
  assert.equal(routinePayload('content: summary'), 'content: summary');
  assert.equal(routinePayload('content: comments linkedin'), 'content: comments linkedin');
  assert.equal(routinePayload('content: post x-sample   short   topic'), 'content: post x-sample short topic');
  for (const bad of ['content: comments', 'content: comments LinkedIn', 'content: publish linkedin',
    'content: summary linkedin', 'content: post', 'content: post linkedin ' + 'x'.repeat(201)]) {
    assert.equal(routinePayload(bad), null, bad);
  }
  assert.equal(contentRequest({ command: 'post', channel: 'linkedin', topic: ' KYA ' }), 'content: post linkedin KYA');
  assert.equal(contentRequest({ command: 'summary', channel: null }), 'content: summary');
  assert.equal(contentRequest({ command: 'comments', channel: '' }), null);
});

test('routine accepts the widget refresh command', () => {
  assert.equal(routinePayload('widget'), 'widget');
  assert.equal(routinePayload(' Widget '), null);
  assert.equal(routinePayload('widget now'), null);
});
