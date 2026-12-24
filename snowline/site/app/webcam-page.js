// Webcams page: one card per place, one main picture, a button per view.
// Pictures load only near the screen, refresh every 2 minutes while on screen,
// and show "No picture right now" instead of a broken image.
import { WEBCAMS, camSrc } from './cams.js';

const REFRESH_MS = 120000;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clock = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// "MDT — Clancy (North)" is the Clancy site, looking north. Views of one site share a card.
const siteName = cam => cam.name.replace(/\s*\([^)]*\)\s*$/, '');
const viewName = cam => { const m = cam.name.match(/\(([^)]*)\)\s*$/); return m ? cap(m[1]) : ''; };

const sites = new Map();
for (const cam of WEBCAMS) {
  const key = siteName(cam);
  if (!sites.has(key)) sites.set(key, { name: key, group: cam.group, link: cam.link, cams: [] });
  sites.get(key).cams.push({ ...cam, view: viewName(cam) });
}
const SITES = [...sites.values()];
const GROUPS = [...new Set(SITES.map(s => s.group))];

const $ = id => document.getElementById(id);
const cards = [];

function build(site, i) {
  const el = document.createElement('article');
  el.className = 'cam';
  el.dataset.group = site.group;
  const multi = site.cams.length > 1;
  const first = site.cams[0];
  const video = first.type === 'iframe';
  el.innerHTML = `
    <a class="cam-pic" href="${esc(site.link)}" target="_blank" rel="noopener" aria-label="Open the source for ${esc(site.name)}">
      ${video ? '' : '<img alt="" decoding="async">'}
      <span class="cam-note ${video ? 'cam-video' : 'cam-none'}">${video ? 'Live video. Tap to watch at the source.' : 'No picture right now'}</span>
    </a>
    <div class="cam-body">
      <h2 class="cam-name">${esc(site.name)}</h2>
      ${multi ? `<div class="chips views" role="group" aria-label="Choose a direction for ${esc(site.name)}">${site.cams.map((c, k) =>
        `<button type="button" class="chip" data-view="${k}" aria-pressed="${k === 0}">${esc(c.view || 'View ' + (k + 1))}</button>`).join('')}</div>` : ''}
      <p class="cam-meta" aria-live="off"></p>
      <a class="cam-src" href="${esc(site.link)}" target="_blank" rel="noopener">Open the source <span aria-hidden="true">&nbsp;↗</span></a>
    </div>`;
  const card = { el, site, cur: 0, img: el.querySelector('img'), meta: el.querySelector('.cam-meta'), visible: false, loaded: false, video };
  if (multi) el.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => show(card, +b.dataset.view)));
  if (card.img) {
    card.img.addEventListener('load', () => {
      el.classList.remove('dead');
      card.meta.textContent = 'Loaded ' + clock(new Date());
    });
    card.img.addEventListener('error', () => {
      el.classList.add('dead');
      card.meta.textContent = '';
    });
  }
  cards.push(card);
  return el;
}

// Set the picture for the current view. Used on first sight, on refresh and on a view change.
function load(card) {
  if (!card.img) return;
  const cam = card.site.cams[card.cur];
  card.img.alt = `${card.site.name}${cam.view ? ', looking ' + cam.view.toLowerCase() : ''}`;
  card.img.src = camSrc(cam, Date.now());
  card.loaded = true;
}

function show(card, k) {
  card.cur = k;
  card.el.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.view === k)));
  card.el.querySelector('.cam-src').href = card.site.cams[k].link;
  card.el.querySelector('.cam-pic').href = card.site.cams[k].link;
  load(card);
}

// Lazy: a card loads its picture once it is within 400 px of the screen. Only cards on screen refresh.
const watch = new IntersectionObserver(entries => {
  for (const e of entries) {
    const card = cards.find(c => c.el === e.target);
    if (!card) continue;
    card.visible = e.isIntersecting;
    if (card.visible && !card.loaded) load(card);
  }
}, { rootMargin: '400px 0px' });

setInterval(() => {
  if (document.hidden) return;
  for (const card of cards) if (card.visible && card.img && card.loaded) load(card);
}, REFRESH_MS);

function filterTo(group) {
  let places = 0, shown = 0;
  for (const card of cards) {
    const on = group === 'all' || card.site.group === group;
    card.el.hidden = !on;
    if (on) { places++; shown += card.site.cams.length; }
  }
  $('empty').hidden = places > 0;
  $('count').textContent = `${places} ${places === 1 ? 'place' : 'places'}, ${shown} ${shown === 1 ? 'camera' : 'cameras'}${group === 'all' ? ' in all' : ''}.`;
  $('areas').querySelectorAll('[data-group]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.group === group)));
}

function init() {
  const cams = $('cams');
  SITES.forEach((s, i) => { const el = build(s, i); cams.appendChild(el); });
  cards.forEach(c => watch.observe(c.el));

  const areas = $('areas');
  const chip = (value, label) => `<button type="button" class="chip" data-group="${esc(value)}" aria-pressed="${value === 'all'}">${esc(label)}</button>`;
  areas.innerHTML = chip('all', 'All areas') + GROUPS.map(g => chip(g, g)).join('');
  areas.addEventListener('click', e => {
    const b = e.target.closest('[data-group]');
    if (b) filterTo(b.dataset.group);
  });
  filterTo('all');
}

init();
