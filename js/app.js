import './frame-guard.js'; // must stay the first import
import { createGitHubClient, GitHubError, isRepository } from './github.js';
import { strings } from './strings.js';
import { createFixtureClient, fixtureMode } from './fixtures.js';
import { createTodayView } from './today-view.js';
import { createObjectView } from './object-view.js';
import { createObjectDrawer } from './object-drawer.js';
import { isObjectPath } from './objects.js';
import { createCalendarView } from './calendar-view.js';
import { createMoreView } from './more-view.js';
import { createContentView } from './content-view.js';
import { createCheckInView } from './check-in-view.js';
import { isEvening } from './check-in-data.js';
import { fireRoutine, isRoutineUrl } from './routine.js';
import { createLabData } from './lab-data.js';
import { showNotice } from './work-dom.js';
import { applyWidgetAction, parseWidgetAction } from './today-data.js';

const SETTINGS_KEY = 'prp.settings';
const TOKEN_KEY = 'prp.githubToken';
const ROUTINE_KEY = 'prp.routine';
const THEME_KEY = 'prp.theme';
const ONE_WEEK = 7 * 24 * 60 * 60 * 1000;
const byId = id => document.getElementById(id);

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readSettings(key) {
  try {
    return JSON.parse(readStorage(key)) ?? {};
  } catch {
    return {};
  }
}

const form = byId('settings-form');
const repositoryField = byId('repository');
const branchField = byId('branch');
const tokenField = byId('token');
const routineForm = byId('routine-form');
const routineUrl = byId('routine-url');
const routineToken = byId('routine-token');
const routineForget = byId('routine-forget');
const routineNotice = byId('routine-notice');
const checkButton = byId('check');
const forgetButton = byId('forget');
const status = byId('connection-status');
const warning = byId('expiry-warning');
const themeField = byId('theme');
const tabs = [...document.querySelectorAll('[data-tab]')];
function revealActiveTab() {
  const active = tabs.find(tab => tab.hasAttribute('aria-current'));
  if (!active) return;
  const nav = active.parentElement;
  const track = nav.getBoundingClientRect();
  const tab = active.getBoundingClientRect();
  const offset = Math.min(0, tab.left - track.left - 3) || Math.max(0, tab.right - track.right + 3);
  if (offset) nav.scrollLeft += offset;
}

window.addEventListener('resize', revealActiveTab);

const routes = new Set([...tabs.map(tab => tab.dataset.tab), 'settings']);
let settings = readSettings(SETTINGS_KEY);
let savedToken = fixtureMode ? null : readStorage(TOKEN_KEY);
let routine = fixtureMode ? {} : readSettings(ROUTINE_KEY);
let activeCheck;
let connection;
const fixtureClient = fixtureMode ? createFixtureClient() : null;
const fixtureLab = fixtureMode ? createLabData(fixtureClient) : null;
const fixtureStats = fixtureMode ? document.createElement('p') : null;
let fixtureMeasure;
if (fixtureStats) {
  fixtureStats.id = 'fixture-requests';
  fixtureStats.className = 'work-muted';
  fixtureStats.hidden = true;
  document.querySelector('main').append(fixtureStats);
}

function measureFixture(route) {
  if (!fixtureStats) return;
  const key = route;
  if (fixtureMeasure?.key === key) return;
  fixtureMeasure = { key, start: fixtureClient.requests };
  fixtureStats.hidden = true;
}

function firstRender(route) {
  if (!fixtureStats || fixtureMeasure?.key !== route || !fixtureStats.hidden) return;
  const count = fixtureClient.requests - fixtureMeasure.start;
  fixtureStats.dataset.count = String(count);
  fixtureStats.textContent = strings.fixtureRequests(count);
  fixtureStats.hidden = false;
}
const todayPanel = byId('today-panel');
const todayView = createTodayView(todayPanel, { fixture: fixtureMode, onResponse: updateExpiration,
  onFirstRender: () => firstRender('today') });
const objectPanel = byId('objects-panel');
const objectView = createObjectView(objectPanel, { fixture: fixtureMode, onResponse: updateExpiration,
  onFirstRender: firstRender });
const calendarPanel = byId('calendar-panel');
const calendarView = createCalendarView(calendarPanel, { fixture: fixtureMode, onResponse: updateExpiration });
const morePanel = byId('more-panel');
const moreView = createMoreView(morePanel, {
  fixture: fixtureMode,
  getRoutine: () => routine.token === savedToken ? {} : routine,
  onResponse: updateExpiration,
});
const contentPanel = byId('content-panel');
const contentView = createContentView(contentPanel, { fixture: fixtureMode, routine: moreView, onResponse: updateExpiration });
const checkInPanel = byId('checkin-panel');
const checkInView = createCheckInView(checkInPanel, { fixture: fixtureMode, routine: moreView, onResponse: updateExpiration });
const checkInTab = tabs.find(tab => tab.dataset.tab === 'morning');
let evening;
let renderedRoute;
let renderedClient;
let renderedLab;
let drawerPath;
let drawerReturn;
let drawerChanges = {};
let codexDraft;
const drawerTabs = new Set(['today', 'directions', 'ideas', 'calendar', 'morning']);
const drawerHistoryKey = 'prpObjectDrawer';
const repository = () => fixtureMode ? 'owner/repo' : settings.repository;
const todayNamespace = () => fixtureMode ? 'fixtures' : JSON.stringify([settings.repository, settings.branch || 'main']);
const drawer = createObjectDrawer({
  fixture: fixtureMode, onResponse: updateExpiration, onClose: closeDrawer,
  onChange(lab, kind) {
    if (lab !== renderedLab) return;
    drawerChanges[kind] = true;
    if (!drawerPath) syncDrawerChanges();
  },
  onCodex(card) {
    codexDraft = card;
    location.hash = '#more';
  },
});

function parseRoute(hash) {
  const [tab, ...parts] = hash.slice(1).split('/');
  const detail = parts.join('/');
  let path;
  if (detail && drawerTabs.has(tab) && !(tab === 'today' && detail === 'focus')) {
    try { path = decodeURIComponent(detail); } catch { path = detail; }
  }
  return { tab, path, focus: tab === 'today' && detail === 'focus' };
}

function closeDrawer() {
  if (history.state?.[drawerHistoryKey]) history.back();
  else {
    history.replaceState(history.state, '', '#' + renderedRoute);
    showRoute();
  }
}

function syncDrawerChanges() {
  const changes = drawerChanges;
  drawerChanges = {};
  if (renderedRoute === 'directions' || renderedRoute === 'ideas') objectView.syncDrawer(changes);
  if (renderedRoute === 'today' && changes.plan) todayView.show(renderedClient, renderedLab, todayNamespace());
  if (renderedRoute === 'morning' && changes.plan) checkInView.syncDrawerPlan();
}

for (const element of document.querySelectorAll('[data-string]')) {
  element.textContent = strings[element.dataset.string];
}
for (const element of document.querySelectorAll('[data-label]')) {
  element.setAttribute('aria-label', strings[element.dataset.label]);
}

function updateCheckInMode() {
  const next = isEvening(new Date());
  if (next === evening) return false;
  evening = next;
  checkInTab.textContent = evening ? strings.evening : strings.morning;
  return true;
}

// A tick from the phone widget: apply it, then show Today.
async function runWidgetAction(action) {
  const notice = byId('widget-notice');
  history.replaceState(history.state, '', '#today');
  const connected = isRepository(settings.repository ?? '') && savedToken;
  const client = fixtureClient || (connected ? connectionFor(settings.repository, settings.branch || 'main', savedToken) : null);
  if (!client) return showRoute();
  let message = action.done ? strings.widgetDone : strings.widgetUndone, kind = 'success';
  try {
    const before = await client.getFile(action.path);
    const result = await client.update(action.path, text => applyWidgetAction(text, action, new Date()),
      'lab: web — виджет: ' + (action.done ? 'готово ' : 'снято ') + action.id);
    if (result.text === before.text) [message, kind] = [strings.widgetStale, 'error'];
  } catch (error) {
    [message, kind] = error instanceof RangeError ? [strings.widgetStale, 'error'] : [strings.widgetError, 'error'];
  }
  showNotice(notice, message, kind);
  setTimeout(() => showNotice(notice, ''), 6000);
  renderedRoute = undefined;
  showRoute();
}

function showRoute() {
  const widgetAction = parseWidgetAction(location.hash);
  if (widgetAction) return void runWidgetAction(widgetAction);
  const addTodo = location.hash === '#add/todo';
  if (addTodo) history.replaceState(history.state, '', '#today');
  const modeChanged = updateCheckInMode();
  const { tab: requested, path, focus } = parseRoute(location.hash);
  const connected = isRepository(settings.repository ?? '') && savedToken;
  const initial = fixtureMode || connected ? 'today' : 'settings';
  const route = routes.has(requested) ? requested : initial;
  const branch = settings.branch || 'main';
  const client = fixtureClient || (connected ? connectionFor(settings.repository, branch, savedToken) : null);
  const lab = fixtureLab ?? (client && connection.lab);
  const changed = renderedRoute !== route || renderedClient !== client;
  if (!path && drawerPath) {
    const origin = drawerReturn;
    drawerPath = drawerReturn = undefined;
    drawer.hide();
    if (!changed) {
      syncDrawerChanges();
      if (origin) {
        window.scrollTo(origin.x, origin.y);
        const opener = origin.anchor?.isConnected ? origin.anchor : [...document.links]
          .find(anchor => anchor.hash === origin.anchor?.hash && anchor.getClientRects().length);
        opener?.focus({ preventScroll: true });
      }
    }
  }

  if (changed || (route === 'morning' && modeChanged) || focus) {
    drawerChanges = {};
    renderedRoute = route;
    renderedClient = client;
    renderedLab = lab;
    const selected = route === 'settings' ? 'more' : route;
    for (const tab of tabs) {
      if (tab.dataset.tab === selected) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    revealActiveTab();
    measureFixture(route);
    checkInPanel.hidden = route !== 'morning';
    if (checkInPanel.hidden) checkInView.hide();
    else checkInView.show(client, lab, repository(), evening);
    todayPanel.hidden = route !== 'today';
    if (todayPanel.hidden) todayView.hide();
    else {
      if (focus) history.replaceState(history.state, '', '#today');
      todayView.show(client, lab, todayNamespace(), focus);
    }
    objectPanel.hidden = route !== 'directions' && route !== 'ideas';
    if (objectPanel.hidden) objectView.hide();
    else objectView.show(client, lab, route);
    calendarPanel.hidden = route !== 'calendar';
    if (calendarPanel.hidden) calendarView.hide();
    else calendarView.show(client, lab);
    contentPanel.hidden = route !== 'content';
    if (contentPanel.hidden) contentView.hide();
    else contentView.show(client);
    morePanel.hidden = route !== 'more';
    if (morePanel.hidden) moreView.hide();
    else {
      moreView.show(client, repository());
      if (codexDraft) moreView.prepareTask(codexDraft);
    }
    codexDraft = undefined;
    byId('settings-panel').hidden = route !== 'settings';
    const title = route === 'morning' && evening ? strings.evening : strings[route];
    document.title = `${title} · ${strings.appName}`;
  }
  if (addTodo && route === 'today') todayView.addTodo();
  if (path) {
    drawerReturn ??= { x: scrollX, y: scrollY };
    drawerPath = path;
    drawer.show(client, lab, path);
  }
}

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  themeField.value = document.documentElement.dataset.theme ?? 'system';
}

function showStatus(message, kind = '') {
  showNotice(status, message, kind);
}

function showExpiration() {
  const expiration = savedToken && settings.expiration;
  const remaining = typeof expiration === 'number' ? expiration - Date.now() : Infinity;
  warning.hidden = remaining > ONE_WEEK;
  if (warning.hidden) warning.textContent = '';
  else if (remaining <= 0) warning.textContent = strings.expired;
  else warning.textContent = strings.expires(new Intl.DateTimeFormat('ru', { dateStyle: 'long' }).format(expiration));
}

function parseExpiration(header) {
  if (!header) return null;
  const iso = header.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (UTC|[+-]\d{4})$/, (_, date, time, zone) =>
    `${date}T${time}${zone === 'UTC' ? 'Z' : zone.slice(0, 3) + ':' + zone.slice(3)}`);
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function connectionError(error) {
  if (!(error instanceof GitHubError)) return error instanceof TypeError ? strings.network : strings.invalidResponse;
  if (error.rateLimited) return strings.rateLimited;
  switch (error.status) {
    case 401: return strings.unauthorized;
    case 403: return strings.forbidden;
    case 404: return strings.notFound;
    default: return strings.requestFailed(error.status);
  }
}

function refreshTokenField() {
  tokenField.placeholder = savedToken ? strings.tokenStored : '';
  forgetButton.disabled = fixtureMode || (!savedToken && !tokenField.value && !activeCheck);
}

// After writes to the data repository, ask the instant request to refresh the phone widget once per burst.
const WIDGET_DELAY_MS = 20000;
let widgetTimer = null;
function scheduleWidgetRefresh() {
  if (fixtureMode || !moreView.routineReady()) return;
  clearTimeout(widgetTimer);
  widgetTimer = setTimeout(fireWidgetRefresh, WIDGET_DELAY_MS);
}
function fireWidgetRefresh() {
  if (widgetTimer === null) return;
  clearTimeout(widgetTimer);
  widgetTimer = null;
  if (moreView.routineReady()) fireRoutine(routine, 'widget').catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') fireWidgetRefresh(); });

function connectionFor(repository, branch, token) {
  if (connection?.repository !== repository || connection.branch !== branch || connection.token !== token) {
    const client = createGitHubClient({ repository, branch, token, onWrite: scheduleWidgetRefresh });
    const lab = createLabData(client, { namespace: JSON.stringify([repository.toLowerCase(), branch]) });
    connection = { repository, branch, token, client, lab };
  }
  return connection.client;
}

function updateExpiration(client) {
  const expiration = parseExpiration(client.tokenExpiration);
  if (client !== connection?.client || expiration === null || expiration === settings.expiration || !savedToken) return;
  settings = { ...settings, expiration };
  showExpiration();
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* Keep the current warning. */ }
}

async function checkConnection(event) {
  event.preventDefault();
  if (activeCheck || fixtureMode) return;
  const repository = repositoryField.value.trim();
  const branch = branchField.value.trim() || 'main';
  const token = tokenField.value.trim() || savedToken;
  if (!isRepository(repository)) return showStatus(strings.invalidRepository, 'error');
  if (!token) return showStatus(strings.missingToken, 'error');

  const controller = new AbortController();
  activeCheck = controller;
  checkButton.disabled = true;
  repositoryField.readOnly = branchField.readOnly = tokenField.readOnly = true;
  refreshTokenField();
  showStatus(strings.checking);
  try {
    const client = connectionFor(repository, branch, token);
    await client.getFile('today.json', { signal: controller.signal });
    if (activeCheck !== controller) return;
    const expiration = parseExpiration(client.tokenExpiration) ?? (savedToken === token ? settings.expiration : null);
    settings = { repository, branch, expiration };
    savedToken = token;
    repositoryField.value = repository;
    branchField.value = branch;
    tokenField.value = '';
    showExpiration();
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      localStorage.setItem(TOKEN_KEY, token);
      showStatus(strings.connected, 'success');
    } catch {
      showStatus(strings.storageUnavailable, 'error');
    }
  } catch (error) {
    if (activeCheck === controller) showStatus(connectionError(error), 'error');
  } finally {
    if (activeCheck === controller) finishCheck();
  }
}

function finishCheck() {
  activeCheck = undefined;
  checkButton.disabled = fixtureMode;
  repositoryField.readOnly = branchField.readOnly = tokenField.readOnly = false;
  refreshTokenField();
}

function forgetToken() {
  activeCheck?.abort();
  connection?.lab.clear();
  connection = undefined;
  savedToken = null;
  tokenField.value = '';
  showExpiration();
  finishCheck();
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    showStatus(strings.forgetFailed, 'error');
    return;
  }
  showStatus(strings.forgotten);
}

function refreshRoutineFields() {
  routineUrl.value = routine.url ?? '';
  routineToken.value = '';
  routineToken.placeholder = routine.token ? strings.tokenStored : '';
  routineForget.disabled = fixtureMode || !routine.token;
  byId('routine-save').disabled = fixtureMode;
  routineUrl.readOnly = routineToken.readOnly = fixtureMode;
}

function saveRoutine(event) {
  event.preventDefault();
  if (fixtureMode) return;
  const url = routineUrl.value.trim();
  const token = routineToken.value.trim() || routine.token;
  const s = strings.moreView;
  if (!isRoutineUrl(url)) return showNotice(routineNotice, s.invalidUrl, 'error');
  if (!token) return showNotice(routineNotice, s.missingToken, 'error');
  if (token === savedToken) return showNotice(routineNotice, s.separateToken, 'error');
  const next = { url, token };
  try {
    localStorage.setItem(ROUTINE_KEY, JSON.stringify(next));
  } catch {
    return showNotice(routineNotice, s.storageError, 'error');
  }
  routine = next;
  refreshRoutineFields();
  showNotice(routineNotice, s.settingsSaved, 'success');
}

function forgetRoutineToken() {
  if (fixtureMode) return;
  const next = { url: routine.url };
  try {
    localStorage.setItem(ROUTINE_KEY, JSON.stringify(next));
  } catch {
    return showNotice(routineNotice, strings.forgetFailed, 'error');
  }
  routine = next;
  refreshRoutineFields();
  showNotice(routineNotice, strings.forgotten, 'success');
}

repositoryField.value = settings.repository ?? '';
branchField.value = settings.branch || 'main';
refreshTokenField();
refreshRoutineFields();
checkButton.disabled = fixtureMode;
applyTheme(readStorage(THEME_KEY));
showExpiration();
showRoute();

window.addEventListener('hashchange', showRoute);
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = event.target.closest('a[href^="#"]');
  if (!anchor || anchor.target) return;
  const { tab, path } = parseRoute(anchor.hash);
  if (tab !== renderedRoute || !isObjectPath(path)) return;
  event.preventDefault();
  drawerReturn = { anchor, x: scrollX, y: scrollY };
  history.pushState({ ...history.state, [drawerHistoryKey]: true }, '', anchor.hash);
  showRoute();
});
function refreshCheckInMode() {
  showRoute();
}
setInterval(refreshCheckInMode, 30_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshCheckInMode();
});
form.addEventListener('submit', checkConnection);
tokenField.addEventListener('input', refreshTokenField);
forgetButton.addEventListener('click', forgetToken);
routineForm.addEventListener('submit', saveRoutine);
routineForget.addEventListener('click', forgetRoutineToken);
themeField.addEventListener('change', () => {
  applyTheme(themeField.value);
  try { localStorage.setItem(THEME_KEY, themeField.value); } catch { /* Keep the current selection. */ }
});
