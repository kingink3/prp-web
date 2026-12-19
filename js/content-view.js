import {
  CONTENT_PATH, activeChannels, chosenText, editText, localSummary, markLikeOnly, markPosted, parseContent,
  peopleStats, pendingDrafts, postedHistory, publications, queueRequest, setPersonDate, skipItem, textLength,
  weekProgress,
} from './content-data.js';
import { contentRequest } from './routine.js';
import { strings } from './strings.js';
import { localIsoMinutes, today } from './util.js';
import { appendLinkedText, button, el, showNotice } from './work-dom.js';

const s = strings.contentView;
const FIXTURE_DATE = '2030-01-15';

function external(text, href, className) {
  let url;
  try { url = new URL(href); } catch { return el('span', text, className); }
  if (!['http:', 'https:'].includes(url.protocol)) return el('span', text, className);
  const anchor = el('a', text, className);
  anchor.href = url.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function section(title, ...children) {
  const node = el('section', undefined, 'card content-section');
  node.append(el('h2', title), ...children);
  return node;
}

export function createContentView(panel, { fixture, routine, onResponse }) {
  const heading = el('h1', s.title);
  const notice = el('p', undefined, 'notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const content = el('div', undefined, 'content-grid');
  panel.append(heading, notice, content);
  let view;
  let cache;
  let channelFilter = null;
  let historyQuery = '';
  let historyOpen = false;
  let peopleOpen = false;

  const dateNow = () => fixture ? FIXTURE_DATE : today();
  const stamp = () => fixture ? FIXTURE_DATE + 'T10:30' : localIsoMinutes();
  const atNow = () => fixture ? new Date(FIXTURE_DATE + 'T10:30') : new Date();

  async function load(state) {
    if (!state.data) showNotice(notice, s.loading);
    try {
      const file = await state.client.getFile(CONTENT_PATH);
      if (view !== state || state.busy) return;
      const fresh = parseContent(file.text);
      const changed = JSON.stringify(fresh) !== JSON.stringify(state.data);
      state.data = fresh;
      if (notice.textContent === s.loading) showNotice(notice, '');
      if (changed) render(state);
    } catch (error) {
      if (view !== state) return;
      if (error?.status === 404) {
        showNotice(notice, '');
        content.replaceChildren(section(s.emptyTitle, el('p', s.emptyText, 'work-muted')));
      } else {
        showNotice(notice, s.loadError, 'error');
        content.replaceChildren(button(s.retry, () => load(state), 'btn'));
      }
    } finally {
      onResponse(state.client);
    }
  }

  async function save(state, mutate, what, success, focusId, unchanged = s.stale) {
    if (state.busy || view !== state) return;
    state.busy = true;
    panel.setAttribute('aria-busy', 'true');
    const before = state.data;
    try {
      const result = await state.client.update(CONTENT_PATH, mutate, 'lab: web — контент: ' + what);
      if (view !== state) return;
      state.data = parseContent(result.text);
      const changed = JSON.stringify(state.data) !== JSON.stringify(before);
      render(state, focusId);
      showNotice(notice, changed ? success : unchanged, changed || unchanged !== s.stale ? 'success' : 'error');
    } catch {
      if (view === state) showNotice(notice, s.saveError, 'error');
    } finally {
      state.busy = false;
      panel.removeAttribute('aria-busy');
      onResponse(state.client);
    }
  }

  async function ask(state, request, feedback) {
    const payload = contentRequest(request);
    if (!payload) return showNotice(feedback, s.badRequest, 'error');
    if (routine?.routineReady()) {
      await routine.dispatch(payload, feedback);
      return;
    }
    await save(state, text => queueRequest(text, request, atNow(), stamp()), 'запрос ' + request.command,
      s.queued, undefined, s.alreadyQueued);
  }

  function channelOf(state, id) {
    return state.data.channels.find(channel => channel?.id === id);
  }

  function renderFilter(state) {
    const tabs = el('nav', undefined, 'work-tabs content-filter');
    tabs.setAttribute('aria-label', s.channels);
    const options = [{ id: null, title: s.all }, ...state.data.channels.filter(Boolean)];
    for (const channel of options) {
      const planned = channel.status && channel.status !== 'active';
      const label = channel.title + (planned ? ' · ' + s.channelStatus[channel.status] : '');
      const pill = button(label, () => {
        channelFilter = channel.id;
        render(state);
        content.querySelector('.content-filter [aria-current]')?.focus();
      });
      if (planned) pill.classList.add('content-planned');
      if (channel.id === channelFilter) pill.setAttribute('aria-current', 'true');
      tabs.append(pill);
    }
    return tabs;
  }

  function renderWeek(state) {
    const rows = el('div', undefined, 'content-week');
    for (const { channel, kinds } of weekProgress(state.data, dateNow(), channelFilter)) {
      const block = el('div', undefined, 'mcard');
      block.append(el('span', channel.title, 'work-muted'));
      if (!kinds.length) block.append(el('p', s.noTargets, 'work-muted'));
      for (const { kind, done, target } of kinds) {
        const line = el('div', undefined, 'content-progress');
        line.append(el('span', s.kinds[kind] + ' ' + done + (target ? '/' + target : '')));
        if (target) {
          const bar = el('progress', undefined, 'pbar');
          bar.max = target;
          bar.value = Math.min(done, target);
          line.append(bar);
        }
        block.append(line);
      }
      rows.append(block);
    }
    if (!rows.childElementCount) rows.append(el('p', s.noActive, 'work-muted'));
    return section(s.week, rows);
  }

  function renderSummary(state) {
    const summary = localSummary(state.data, dateNow(), channelFilter);
    const list = el('ul', undefined, 'content-summary');
    const posted = Object.entries(summary.posted).map(([id, count]) => (channelOf(state, id)?.title ?? id) + ': ' + count);
    list.append(el('li', s.postedWeek(posted.join(' · ') || '0')));
    list.append(el('li', s.draftsCount(summary.drafts)));
    if (summary.due.length) list.append(el('li', s.dueList(summary.due.join(', '))));
    if (summary.close.length) list.append(el('li', s.closeList(summary.close.join(', '))));
    if (summary.requests) list.append(el('li', s.requestsCount(summary.requests)));
    const children = [list];
    if (state.data.summary?.text) {
      const agent = el('div', undefined, 'content-agent-summary');
      agent.append(el('h3', s.agentSummary(state.data.summary.date || '')));
      const body = el('p', undefined, 'work-text');
      appendLinkedText(body, state.data.summary.text);
      agent.append(body);
      children.push(agent);
    }
    const feedback = el('p', undefined, 'notice');
    feedback.hidden = true;
    const actions = el('div', undefined, 'actions');
    actions.append(button(s.askSummary, () => ask(state, { command: 'summary', channel: null }, feedback), 'btn small'));
    children.push(actions, feedback);
    return section(s.summary, ...children);
  }

  function renderAgents(state) {
    const channels = activeChannels(state.data);
    const form = el('div', undefined, 'content-agents');
    const select = el('select');
    select.setAttribute('aria-label', s.channel);
    for (const channel of channels) {
      const option = el('option', channel.title);
      option.value = channel.id;
      select.append(option);
    }
    if (channelFilter && channels.some(channel => channel.id === channelFilter)) select.value = channelFilter;
    const topic = el('input');
    topic.type = 'text';
    topic.placeholder = s.topic;
    topic.setAttribute('aria-label', s.topic);
    topic.maxLength = 200;
    const feedback = el('p', undefined, 'notice');
    feedback.hidden = true;
    const actions = el('div', undefined, 'actions');
    actions.append(
      button(s.askComments, () => ask(state, { command: 'comments', channel: select.value }, feedback), 'btn'),
      button(s.askPost, () => ask(state, { command: 'post', channel: select.value, topic: topic.value }, feedback), 'btn'),
    );
    if (!channels.length) for (const control of actions.children) control.disabled = true;
    form.append(select, topic, actions, feedback);
    const hint = el('p', s.agentsHint, 'hint');
    return section(s.agents, hint, form);
  }

  function itemMeta(state, item) {
    const meta = el('p', undefined, 'work-muted content-meta');
    const channel = channelOf(state, item.channel);
    meta.append([channel?.title ?? item.channel, s.kinds[item.kind] ?? item.kind, item.date].join(' · '));
    const person = state.data.people.find(entry => entry?.id === item.target?.person);
    const who = person?.name || item.target?.author;
    if (who || item.target?.url) {
      meta.append(' · ');
      meta.append(item.target?.url ? external(who || s.source, item.target.url) : who);
    }
    return meta;
  }

  function lengthBadge(state, item, text) {
    const { unit, value } = textLength(channelOf(state, item.channel)?.platform, text);
    return el('span', s.length[unit](value), 'badge');
  }

  function renderDraft(state, item) {
    const card = el('li', undefined, 'content-item');
    card.dataset.contentId = item.id;
    if (item.title) card.append(el('h3', item.title));
    card.append(itemMeta(state, item));
    if (item.summary) card.append(el('p', item.summary, 'content-summary-text'));
    const variants = Array.isArray(item.variants) ? item.variants : [];
    const options = item.text && !variants.includes(item.text) ? [...variants, item.text] : variants;
    const url = el('input');
    url.type = 'url';
    url.placeholder = s.postedUrl;
    url.setAttribute('aria-label', s.postedUrl);
    const list = el('ol', undefined, 'content-variants');
    options.forEach((text, index) => {
      const row = el('li', undefined, 'content-variant');
      const label = index < variants.length ? s.variant(index) : s.ownText;
      const head = el('div', undefined, 'content-variant-head');
      head.append(el('strong', label), lengthBadge(state, item, text));
      row.append(head, el('p', text, 'work-text'));
      const actions = el('div', undefined, 'actions');
      actions.append(
        button(s.copy, async () => {
          try {
            await navigator.clipboard.writeText(text);
            showNotice(notice, s.copied, 'success');
          } catch {
            showNotice(notice, s.copyFailed, 'error');
          }
        }, 'btn small'),
        button(s.posted, () => save(state, value => markPosted(value, item.id,
          index < variants.length ? { variant: index, postedUrl: url.value } : { text, postedUrl: url.value }, stamp()),
        'опубликовано ' + item.id, s.markedPosted), 'btn small primary'),
      );
      row.append(actions);
      list.append(row);
    });
    if (!options.length) list.append(el('li', s.noText, 'work-muted'));
    card.append(list);
    if (Array.isArray(item.facts) && item.facts.length) {
      const facts = el('details', undefined, 'content-facts');
      facts.append(el('summary', s.facts(item.facts.length)));
      const ul = el('ul');
      for (const fact of item.facts) {
        const li = el('li', (fact?.claim ?? '') + ' ');
        if (fact?.url) li.append(external(s.source, fact.url));
        ul.append(li);
      }
      facts.append(ul);
      card.append(facts);
    }
    if (item.asset) card.append(el('p', s.asset(item.asset), 'work-muted'));
    const editor = el('div', undefined, 'content-editor');
    editor.hidden = true;
    const area = el('textarea');
    area.rows = 4;
    area.setAttribute('aria-label', s.edit);
    area.value = chosenText(item);
    editor.append(area, button(s.saveText, () => save(state, value => editText(value, item.id, area.value, stamp()),
      'правка ' + item.id, s.saved, item.id), 'btn small primary'));
    const actions = el('div', undefined, 'actions content-actions');
    actions.append(url, button(s.edit, () => {
      editor.hidden = !editor.hidden;
      if (!editor.hidden) area.focus();
    }, 'btn small'));
    if (channelOf(state, item.channel)?.platform === 'linkedin' && item.kind === 'comment') {
      actions.append(button(s.likeOnly, () => save(state, value => markLikeOnly(value, item.id, stamp()),
        'только лайк ' + item.id, s.markedLike), 'btn small'));
    }
    actions.append(button(s.skip, () => save(state, value => skipItem(value, item.id, stamp()),
      'пропуск ' + item.id, s.skipped), 'btn small'));
    card.append(actions, editor);
    return card;
  }

  function renderDrafts(state) {
    const drafts = pendingDrafts(state.data, channelFilter);
    const list = el('ul', undefined, 'work-list content-list');
    for (const item of drafts) list.append(renderDraft(state, item));
    if (!drafts.length) list.append(el('li', s.noDrafts, 'work-muted'));
    return section(s.drafts(drafts.length), list);
  }

  function renderPublications(state) {
    const { idea, posted } = publications(state.data, channelFilter);
    const children = [];
    const ideas = el('ul', undefined, 'work-list content-list');
    for (const item of idea) {
      const row = el('li', undefined, 'content-item');
      row.dataset.contentId = item.id;
      row.append(el('h3', item.title || s.untitled), itemMeta(state, item));
      if (item.summary) row.append(el('p', item.summary, 'content-summary-text'));
      const feedback = el('p', undefined, 'notice');
      feedback.hidden = true;
      const actions = el('div', undefined, 'actions');
      actions.append(
        button(s.toDraft, () => ask(state, { command: 'post', channel: item.channel, topic: item.title || '' }, feedback), 'btn small'),
        button(s.skip, () => save(state, value => skipItem(value, item.id, stamp()), 'пропуск ' + item.id, s.skipped), 'btn small'),
      );
      row.append(actions, feedback);
      ideas.append(row);
    }
    children.push(el('h3', s.ideas(idea.length)));
    children.push(idea.length ? ideas : el('p', s.noIdeas, 'work-muted'));
    children.push(el('h3', s.recentPosts));
    if (posted.length) {
      const recent = el('ul', undefined, 'work-list content-list');
      for (const item of posted.slice(0, 5)) recent.append(renderPosted(state, item));
      children.push(recent);
    } else children.push(el('p', s.noPosts, 'work-muted'));
    return section(s.publications, ...children);
  }

  function renderPosted(state, item) {
    const row = el('li', undefined, 'content-done');
    row.dataset.contentId = item.id;
    const head = el('p', undefined, 'content-meta');
    head.append(el('strong', item.title || s.kinds[item.kind] || item.kind), ' ');
    if (item.posted_url) head.append(external(s.open, item.posted_url));
    row.append(head, itemMeta(state, item));
    const text = item.text || item.note;
    if (text) row.append(el('p', text, 'work-text content-done-text'));
    return row;
  }

  function personRow(state, entry, withActions) {
    const { person } = entry;
    const row = el('li', undefined, 'content-person');
    const name = person.url ? external(person.name, person.url) : el('span', person.name);
    const head = el('p', undefined, 'content-meta');
    head.append(name, el('span', ' · ' + (person.group || '') + ' · ' + s.interactions(entry.comments, entry.interactions) +
      (entry.last ? ' · ' + entry.last : ''), 'work-muted'));
    if (person.accepted) head.append(' ', el('span', s.accepted, 'badge'));
    else if (person.invite_sent) head.append(' ', el('span', s.invited(person.invite_sent), 'badge'));
    row.append(head);
    if (person.role) row.append(el('p', person.role, 'work-muted'));
    if (withActions) {
      const actions = el('div', undefined, 'actions');
      if (!person.invite_sent) {
        actions.append(button(s.inviteSent, () => save(state, value => setPersonDate(value, person.id, 'invite_sent', dateNow()),
          'приглашение ' + person.id, s.savedInvite), 'btn small'));
      } else if (!person.accepted) {
        actions.append(button(s.markAccepted, () => save(state, value => setPersonDate(value, person.id, 'accepted', dateNow()),
          'контакт ' + person.id, s.savedAccepted), 'btn small'));
      }
      if (actions.childElementCount) row.append(actions);
    }
    return row;
  }

  function renderPeople(state) {
    const stats = peopleStats(state.data, channelFilter);
    if (!stats.length) return null;
    const children = [];
    const due = stats.filter(entry => entry.due);
    const close = stats.filter(entry => entry.close);
    const waiting = stats.filter(entry => entry.person.invite_sent && !entry.person.accepted);
    for (const [title, list] of [[s.due(due.length), due], [s.close(close.length), close], [s.waiting(waiting.length), waiting]]) {
      if (!list.length) continue;
      const ul = el('ul', undefined, 'work-list');
      for (const entry of list) ul.append(personRow(state, entry, true));
      children.push(el('h3', title), ul);
    }
    if (!due.length) children.unshift(el('p', s.noDue, 'work-muted'));
    const all = el('details', undefined, 'content-people-all');
    all.open = peopleOpen;
    all.addEventListener('toggle', () => { peopleOpen = all.open; });
    all.append(el('summary', s.allPeople(stats.length)));
    const ul = el('ul', undefined, 'work-list');
    for (const entry of stats) ul.append(personRow(state, entry, true));
    all.append(ul);
    children.push(all);
    return section(s.people, ...children);
  }

  function renderHistory(state) {
    const details = el('details', undefined, 'card content-section content-history');
    details.open = historyOpen;
    details.addEventListener('toggle', () => { historyOpen = details.open; });
    const days = postedHistory(state.data, channelFilter, historyQuery);
    const total = days.reduce((sum, day) => sum + day.items.length, 0);
    details.append(el('summary', s.history(total)));
    const search = el('input');
    search.type = 'search';
    search.placeholder = s.search;
    search.setAttribute('aria-label', s.search);
    search.value = historyQuery;
    const list = el('div', undefined, 'content-days');
    const fill = () => {
      const found = postedHistory(state.data, channelFilter, historyQuery);
      list.replaceChildren();
      for (const day of found) {
        const group = el('section', undefined, 'work-group');
        group.append(el('h3', day.date));
        const ul = el('ul', undefined, 'work-list content-list');
        for (const item of day.items) ul.append(renderPosted(state, item));
        group.append(ul);
        list.append(group);
      }
      if (!found.length) list.append(el('p', s.nothingFound, 'work-muted'));
    };
    search.addEventListener('input', () => {
      historyQuery = search.value;
      fill();
    });
    fill();
    details.append(search, list);
    return details;
  }

  function render(state, focusId) {
    if (channelFilter && !state.data.channels.some(channel => channel?.id === channelFilter)) channelFilter = null;
    const main = el('div', undefined, 'content-main');
    const side = el('div', undefined, 'content-side');
    main.append(renderDrafts(state), renderPublications(state), renderHistory(state));
    side.append(renderWeek(state), renderSummary(state), renderAgents(state));
    const people = renderPeople(state);
    if (people) side.append(people);
    const columns = el('div', undefined, 'content-columns');
    columns.append(main, side);
    content.replaceChildren(renderFilter(state), columns);
    if (focusId) {
      const target = content.querySelector(`[data-content-id="${CSS.escape(focusId)}"]`);
      if (target) {
        target.tabIndex = -1;
        target.focus();
      }
    }
  }

  return {
    show(client) {
      if (view?.client === client && view.data) {
        render(view);
        load(view);
        return;
      }
      view = { client, data: cache?.client === client ? cache.data : undefined };
      content.replaceChildren();
      if (view.data) render(view);
      if (!client) {
        showNotice(notice, '');
        const link = el('a', strings.settings);
        link.href = '#settings';
        content.append(link);
        return;
      }
      load(view);
    },
    hide() {
      if (view?.data) cache = { client: view.client, data: view.data };
      view = undefined;
    },
  };
}
