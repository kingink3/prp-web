// Pure logic for content.json (format: docs/lab-schema.md, section content.json). No DOM here.
export const CONTENT_PATH = 'content.json';
export const CONTENT_KINDS = ['post', 'article', 'card', 'comment', 'reply', 'like'];
export const PUBLICATION_KINDS = ['post', 'article', 'card'];
export const INVITE_AT = 5;
export const CLOSE_AT = 3;
const OPEN = new Set(['idea', 'draft']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHANNEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseContent(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Expected a content object');
  for (const key of ['channels', 'people', 'items', 'requests']) {
    if (data[key] === undefined) data[key] = [];
    if (!Array.isArray(data[key])) throw new TypeError(`Expected ${key} to be a list`);
  }
  if (!data.summary || typeof data.summary !== 'object') data.summary = { date: null, text: '' };
  return data;
}

const serialize = data => JSON.stringify(data, null, 2) + '\n';

function findItem(data, id) {
  const item = data.items.find(entry => entry?.id === id);
  if (!item) throw new Error('Unknown content item ' + id);
  return item;
}

function findPerson(data, id) {
  const person = data.people.find(entry => entry?.id === id);
  if (!person) throw new Error('Unknown person ' + id);
  return person;
}

// Each mutation takes the file text and returns new text. A change that another device already made
// (the item is no longer open) returns the text unchanged, so the caller can report it as stale.
function mutateItem(text, id, at, change) {
  const data = parseContent(text);
  const item = findItem(data, id);
  if (!OPEN.has(item.status)) return text;
  change(item);
  item.updated = at;
  return serialize(data);
}

export function chosenText(item, choice = {}) {
  if (typeof choice.text === 'string' && choice.text.trim()) return choice.text.trim();
  const variants = Array.isArray(item.variants) ? item.variants : [];
  if (Number.isInteger(choice.variant) && variants[choice.variant] !== undefined) return variants[choice.variant];
  return item.text || variants[0] || '';
}

export function markPosted(text, id, choice = {}, at) {
  return mutateItem(text, id, at, item => {
    item.text = chosenText(item, choice);
    item.status = 'posted';
    const url = String(choice.postedUrl ?? '').trim();
    if (/^https?:\/\/\S+$/i.test(url)) item.posted_url = url;
  });
}

export function markLikeOnly(text, id, at) {
  return mutateItem(text, id, at, item => {
    const draft = item.text || (Array.isArray(item.variants) ? item.variants[0] : '') || '';
    if (draft) item.note = item.note ? item.note + '\n' + draft : draft;
    item.kind = 'like';
    item.status = 'posted';
    item.text = '';
  });
}

export function skipItem(text, id, at) {
  return mutateItem(text, id, at, item => { item.status = 'skipped'; });
}

// Editing is also allowed on posted items (a typo fixed after publishing); skipped items stay as they are.
export function editText(text, id, value, at) {
  const data = parseContent(text);
  const item = findItem(data, id);
  const next = String(value ?? '').trim();
  if (item.status === 'skipped' || item.text === next) return text;
  item.text = next;
  item.updated = at;
  return serialize(data);
}

export function setPersonDate(text, personId, field, date) {
  if (field !== 'invite_sent' && field !== 'accepted') throw new TypeError('Unknown person field ' + field);
  if (!DATE.test(date)) throw new TypeError('Expected YYYY-MM-DD');
  const data = parseContent(text);
  const person = findPerson(data, personId);
  if (person[field]) return text;
  person[field] = date;
  if (field === 'accepted' && !person.invite_sent) person.invite_sent = date;
  return serialize(data);
}

export function requestId(data, at) {
  const base = 'cr-' + Math.floor(at.getTime() / 1000);
  let id = base;
  for (let n = 1; data.requests.some(request => request?.id === id); n++) id = base + n;
  return id;
}

export function queueRequest(text, { command, channel = null, topic = '' }, at, created) {
  if (!['comments', 'post', 'summary'].includes(command)) throw new TypeError('Unknown command ' + command);
  if (channel !== null && !CHANNEL.test(channel)) throw new TypeError('Bad channel');
  const data = parseContent(text);
  if (channel !== null && !data.channels.some(entry => entry?.id === channel)) throw new Error('Unknown channel ' + channel);
  const duplicate = data.requests.some(request => request?.status === 'pending' && request.command === command &&
    (request.channel ?? null) === channel && (request.topic ?? '') === topic.trim());
  if (duplicate) return text;
  data.requests.push({
    id: requestId(data, at), command, channel, topic: topic.trim(), status: 'pending', created, done_at: null,
  });
  return serialize(data);
}

// ISO week (Monday to Sunday) of a YYYY-MM-DD date, computed on calendar dates only.
export function isoWeek(date) {
  if (!DATE.test(date)) throw new TypeError('Expected YYYY-MM-DD');
  const day = new Date(date + 'T00:00:00Z');
  const weekday = (day.getUTCDay() + 6) % 7;
  const start = new Date(day);
  start.setUTCDate(day.getUTCDate() - weekday);
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  const thursday = new Date(start);
  thursday.setUTCDate(start.getUTCDate() + 3);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday - yearStart) / 86400000 + 1) / 7);
  const iso = value => value.toISOString().slice(0, 10);
  return { year: thursday.getUTCFullYear(), week, start: iso(start), end: iso(end) };
}

const visibleChannel = (item, channel) => !channel || item.channel === channel;

export function activeChannels(data) {
  return data.channels.filter(channel => channel?.status === 'active');
}

export function weekProgress(data, date, channel = null) {
  const { start, end } = isoWeek(date);
  return activeChannels(data).filter(entry => !channel || entry.id === channel).map(entry => {
    const posted = data.items.filter(item => item?.channel === entry.id && item.status === 'posted' &&
      item.date >= start && item.date <= end);
    const targets = entry.targets && typeof entry.targets === 'object' ? entry.targets : {};
    const kinds = CONTENT_KINDS.filter(kind => targets[kind] !== undefined || posted.some(item => item.kind === kind))
      .map(kind => ({ kind, done: posted.filter(item => item.kind === kind).length, target: targets[kind] ?? 0 }));
    return { channel: entry, kinds };
  });
}

const newestFirst = (a, b) => (b.date || '').localeCompare(a.date || '') ||
  String(b.created || '').localeCompare(String(a.created || '')) || String(b.id).localeCompare(String(a.id));

export function pendingDrafts(data, channel = null) {
  return data.items.filter(item => item?.status === 'draft' && visibleChannel(item, channel)).sort(newestFirst);
}

export function publications(data, channel = null) {
  const items = data.items.filter(item => PUBLICATION_KINDS.includes(item?.kind) && visibleChannel(item, channel));
  return {
    idea: items.filter(item => item.status === 'idea').sort(newestFirst),
    posted: items.filter(item => item.status === 'posted').sort(newestFirst),
  };
}

export function peopleStats(data, channel = null) {
  const stats = data.people.filter(person => person && (!channel || person.channel === channel)).map(person => {
    const done = data.items.filter(item => item?.status === 'posted' && item.target?.person === person.id);
    const interactions = done.length;
    const last = done.reduce((max, item) => item.date > max ? item.date : max, '');
    const invited = Boolean(person.invite_sent);
    // Likes count as interactions, but only published comments and replies make an invite due.
    const comments = done.filter(item => item.kind === 'comment' || item.kind === 'reply').length;
    return {
      person, interactions, last, comments,
      likes: done.filter(item => item.kind === 'like').length,
      due: !invited && comments >= INVITE_AT,
      close: !invited && comments >= CLOSE_AT && comments < INVITE_AT,
    };
  });
  return stats.sort((a, b) => b.interactions - a.interactions || b.last.localeCompare(a.last) ||
    String(a.person.name).localeCompare(String(b.person.name)));
}

export function postedHistory(data, channel = null, query = '') {
  const needle = query.trim().toLowerCase();
  const people = new Map(data.people.map(person => [person?.id, person?.name]));
  const days = new Map();
  for (const item of data.items.filter(entry => entry?.status === 'posted' && visibleChannel(entry, channel)).sort(newestFirst)) {
    if (needle) {
      const haystack = [item.title, item.text, item.summary, item.note, people.get(item.target?.person), item.target?.author]
        .filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    if (!days.has(item.date)) days.set(item.date, []);
    days.get(item.date).push(item);
  }
  return [...days].map(([date, items]) => ({ date, items }));
}

export function localSummary(data, date, channel = null) {
  const { start, end } = isoWeek(date);
  const posted = {};
  for (const entry of activeChannels(data)) {
    if (channel && entry.id !== channel) continue;
    posted[entry.id] = data.items.filter(item => item?.channel === entry.id && item.status === 'posted' &&
      item.date >= start && item.date <= end).length;
  }
  const people = peopleStats(data, channel);
  return {
    posted,
    drafts: pendingDrafts(data, channel).length,
    due: people.filter(entry => entry.due).map(entry => entry.person.name),
    close: people.filter(entry => entry.close).map(entry => entry.person.name),
    requests: data.requests.filter(request => request?.status === 'pending').length,
  };
}

// X counts every URL as 23 characters. Tokens that X auto-links (domains, file names like config.php) count the same.
const LINKISH = /\b(?:https?:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|js|php|ai|dev|app|gov|co|me|ly|sh|xyz|info)\b\S*)/gi;

export function xLength(text) {
  const value = String(text ?? '');
  let length = 0;
  const rest = value.replace(LINKISH, () => { length += 23; return ''; });
  for (const char of rest) length += /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u.test(char) ? 2 : 1;
  return length;
}

export function wordCount(text) {
  return String(text ?? '').trim().split(/\s+/).filter(Boolean).length;
}

export function textLength(platform, text) {
  return platform === 'x' ? { unit: 'chars', value: xLength(text) } : { unit: 'words', value: wordCount(text) };
}
