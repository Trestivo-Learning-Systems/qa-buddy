const $ = (s) => document.querySelector(s);
const menu = $('header nav');
const more = $('#moreNav');
const icons = {
  workspace: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  library: 'M4 4h6v16H4z M13 5l5-1 3 15-5 1z M4 8h6',
  desktop: 'M3 4h18v13H3z M12 17v4 M8 21h8',
  intelligence: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14',
  support: 'M5 3h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 2-2z M12 7v4 M12 14v.1',
  reports: 'M4 3v17h17 M9 15v-4 M14 15V5 M19 15V8',
  runs: 'M3 5v5h5 M4 9a9 9 0 1 1 1 9 M12 7v6l4 2',
  connections: 'M9 15l6-6 M10 6l2-2a5 5 0 0 1 8 8l-2 2 M14 18l-2 2a5 5 0 0 1-8-8l2-2',
};
for (const link of menu.querySelectorAll('a')) {
  const d = icons[link.hash.slice(1)];
  link.insertAdjacentHTML(
    'afterbegin',
    `<svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`,
  );
}
function toggle(open) {
  menu.classList.toggle('expanded', open);
  more.setAttribute('aria-expanded', String(open));
  more.textContent = open ? 'Less ▴' : 'More ▾';
}
more.onclick = () => toggle(!menu.classList.contains('expanded'));
document.addEventListener('click', (e) => {
  if (e.target !== more) toggle(false);
});
let current;
export function navigate(view) {
  if (current === location.hash) return;
  if (current !== undefined && view !== 'builder') $('main').focus({ preventScroll: true });
  current = location.hash;
  toggle(false);
  const route = { builder: 'workspace', detail: 'workspace', result: 'runs' }[view] || view;
  for (const a of menu.querySelectorAll('a')) {
    if (a.hash === '#' + route) {
      a.setAttribute('aria-current', 'page');
      more.classList.toggle('selected', a.classList.contains('extra'));
      document.title =
        ({ builder: 'New campaign', detail: 'Campaign', result: 'Run report' }[view] || a.textContent) +
        ' · QA Buddy';
    } else a.removeAttribute('aria-current');
  }
}
const guide = $('#guide'),
  search = $('#guideSearch'),
  choices = $('#topicPicker'),
  list = $('#topicList');
const topics = [...guide.querySelectorAll('details')].map((node) => {
  const title = node.querySelector('summary').textContent;
  const strip = document.createElement('div');
  strip.className = 'walkthrough';
  node.dataset.steps.split(' / ').forEach((step, i) => {
    const stop = document.createElement('span');
    const badge = document.createElement('b');
    badge.textContent = i + 1;
    stop.append(badge, step);
    strip.append(stop);
  });
  node.querySelector('summary').after(strip);
  if (node.dataset.image) {
    const image = document.createElement('img');
    image.loading = 'lazy';
    image.alt = 'Example from QA Buddy · ' + node.dataset.caption;
    image.src = '/guide/' + node.dataset.image + '.png';
    const figure = document.createElement('figure'),
      caption = document.createElement('figcaption');
    caption.textContent = node.dataset.caption;
    const zoom = document.createElement('button');
    zoom.className = 'zoomPreview';
    zoom.setAttribute('aria-label', 'Enlarge example · ' + node.dataset.caption);
    zoom.append(image);
    zoom.onclick = () => {
      const open = figure.classList.toggle('enlarged');
      zoom.setAttribute('aria-label', (open ? 'Shrink' : 'Enlarge') + ' example · ' + node.dataset.caption);
    };
    figure.append(zoom, caption);
    strip.after(figure);
  }
  const button = document.createElement('button');
  button.textContent = title;
  const record = { node, title, button, content: node.textContent.toLowerCase() };
  button.onclick = () => select(record);
  return record;
});
const order = ['Start', 'Plan', 'Learn', 'Results', 'Team'];
topics.sort((a, b) => order.indexOf(a.node.dataset.group) - order.indexOf(b.node.dataset.group));
let matches = [];
function select(topic) {
  for (const t of topics) {
    t.node.hidden = t !== topic;
    t.node.open = t === topic;
    t.button.setAttribute('aria-pressed', String(t === topic));
  }
  choices.selectedIndex = matches.indexOf(topic);
  $('.topics').scrollTop = 0;
}
function filter(anchor) {
  const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const rank = (t) => words.filter((w) => t.title.toLowerCase().includes(w)).length;
  matches = topics.filter((t) => words.every((w) => t.content.includes(w))).sort((a, b) => rank(b) - rank(a));
  list.replaceChildren();
  choices.replaceChildren();
  let group;
  for (const t of matches) {
    if (!words.length && group !== t.node.dataset.group) {
      group = t.node.dataset.group;
      const heading = document.createElement('b');
      heading.textContent = group;
      list.append(heading);
    }
    list.append(t.button);
    choices.add(new Option(t.title));
  }
  choices.hidden = !matches.length;
  $('#guideCount').textContent = matches.length
    ? matches.length + (matches.length === 1 ? ' topic' : ' topics')
    : 'No matches. Try “Windows”, “save” or “retest”.';
  const active = matches.find((t) => t.node.dataset.topic === anchor) || matches[0];
  select(active);
  list.scrollTop = 0;
  if (anchor) active?.button.scrollIntoView({ block: 'nearest' });
}
choices.onchange = () => select(matches[choices.selectedIndex]);
search.oninput = () => filter();
$('#clearGuide').onclick = () => {
  search.value = '';
  filter();
  search.focus();
};
$('#help').onclick = () => {
  const view = $('main > section:not([hidden])')?.id;
  const anchor =
    view === 'builder'
      ? $('#builder form:not([hidden])')?.id
      : view === 'desktop' && $('[name=surface]:checked').value === 'windows'
        ? 'windows'
        : view;
  search.value = '';
  guide.showModal();
  filter(anchor);
  search.focus();
};
$('#closeGuide').onclick = () => guide.close();
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu.classList.contains('expanded')) {
    toggle(false);
    more.focus();
  }
  if (
    e.key === '?' &&
    !guide.open &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.target.closest('input,textarea,select,[contenteditable]')
  ) {
    e.preventDefault();
    $('#help').click();
  }
});
