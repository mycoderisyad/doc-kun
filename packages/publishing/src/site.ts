import { readFileSync } from 'node:fs';

/** Studio's stylesheets, shared by Studio and the HTML site so both read the same. */
const THEME = ['base', 'components', 'shell', 'reader'] as const;
let theme: string | undefined;
export function themeCss(): string {
  return (theme ??= THEME.map((name) => readFileSync(new URL(`../theme/${name}.css`, import.meta.url), 'utf8')).join('\n'));
}

// Static first-party script. The renderer prepends the escaped JSON search index.
export const script = `
const root = document.documentElement;
const search = document.querySelector('.search input');
const theme = document.getElementById('theme');
const chapters = [...document.querySelectorAll('article.reader')];
const links = [...document.querySelectorAll('.sidebar .nav-link')];
const rails = [...document.querySelectorAll('.rail-links')];
const panel = document.getElementById('evidence');
const sidebar = document.querySelector('.sidebar');
const toggle = document.querySelector('.nav-toggle');
let current = chapters[0];
try { const saved = localStorage.getItem('doc-kun-theme'); if (saved === 'dark' || saved === 'light') root.dataset.theme = saved; } catch {}
theme.addEventListener('click', () => {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('doc-kun-theme', root.dataset.theme); } catch {}
});
toggle.addEventListener('click', () => {
  const open = sidebar.classList.toggle('open');
  toggle.setAttribute('aria-expanded', String(open));
});
function show(chapter, target) {
  if (!chapter) return;
  current = chapter;
  chapters.forEach(c => { c.hidden = c !== chapter; });
  links.forEach(a => a.hash === '#' + chapter.id ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current'));
  rails.forEach(r => { r.hidden = r.dataset.for !== chapter.id; });
  document.getElementById('empty').hidden = true;
  if (panel) panel.hidden = true;
  sidebar.classList.remove('open');
  toggle.setAttribute('aria-expanded', 'false');
  if (target && target !== chapter) target.scrollIntoView({ block: 'start' });
  else window.scrollTo(0, 0);
}
function route() {
  const target = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  show(target ? target.closest('article.reader') : chapters[0], target);
}
window.addEventListener('hashchange', route);
route();
function filter() {
  const term = search.value.trim().toLowerCase();
  const matches = chapters.filter((c, i) => index[i].includes(term));
  links.forEach(a => { a.hidden = !matches.some(c => '#' + c.id === a.hash); });
  document.querySelectorAll('.sidebar .nav-group').forEach(g => { g.hidden = ![...g.querySelectorAll('.nav-link')].some(a => !a.hidden); });
  if (!matches.length) {
    chapters.forEach(c => { c.hidden = true; });
    rails.forEach(r => { r.hidden = true; });
    document.getElementById('empty').hidden = false;
  } else if (!matches.includes(current) || current.hidden) show(matches[0]);
}
search.addEventListener('input', filter);
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.focus(); }
});
document.querySelector('.topbar select')?.addEventListener('change', event => {
  if (event.target.value) location.assign(event.target.value);
});
function reveal(content) {
  if (!panel) return;
  panel.replaceChildren(content.cloneNode(true));
  panel.hidden = false;
  if (matchMedia('(max-width: 74.9375rem)').matches) panel.scrollIntoView({ block: 'nearest' });
}
document.querySelectorAll('.note-link').forEach(button => button.addEventListener('click', () => {
  const source = document.getElementById(button.dataset.note);
  if (source) reveal(source.content);
}));
document.querySelectorAll('[data-node]').forEach(node => node.addEventListener('click', event => {
  event.preventDefault();
  if (search.value) { search.value = ''; filter(); }
  const source = node.closest('figure').querySelector('template[data-panel="' + node.dataset.node + '"]');
  history.pushState(null, '', node.hash);
  route();
  if (source) reveal(source.content);
}));
`;

/**
 * What the site needs beyond Studio's stylesheets: the element reset Studio gets from Tailwind's
 * preflight, the embedded static Geist faces, and the few parts Studio draws with React components.
 */
export const siteCss = `
@layer base{
*,::before,::after{box-sizing:border-box;margin:0;padding:0;border:0 solid}
html{-webkit-text-size-adjust:100%;tab-size:4;line-height:1.5}
h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit}
a{color:inherit;text-decoration:inherit}
ol,ul,menu{list-style:none}
img,svg,video{display:block;vertical-align:middle}
img,video{max-width:100%;height:auto}
button,input,select,textarea{font:inherit;color:inherit;background:transparent;letter-spacing:inherit}
button{cursor:pointer}
table{border-collapse:collapse;text-indent:0;border-color:inherit}
summary{display:list-item}
[hidden]:where(:not([hidden='until-found'])){display:none!important}
}
:root{--font-sans:'Geist',ui-sans-serif,system-ui,'Segoe UI',sans-serif;--font-mono:'Geist Mono',ui-monospace,'Cascadia Mono',Consolas,monospace}
.docs-site .crumb h1{overflow:hidden;color:var(--copy);font-size:inherit;font-weight:400;text-overflow:ellipsis}
.topbar-version{color:var(--muted);font-family:var(--font-mono);font-size:.8125rem}
.icon-btn .theme-light{display:none}
html[data-theme=dark] .icon-btn .theme-light{display:block}
html[data-theme=dark] .icon-btn .theme-dark{display:none}
@media (prefers-color-scheme:dark){html:not([data-theme=light]) .icon-btn .theme-light{display:block}html:not([data-theme=light]) .icon-btn .theme-dark{display:none}}
.sidebar .search{margin:0 .25rem 1.25rem}
.sidebar .search .input{width:100%}
.sidebar-meta{margin-top:1.5rem;padding:1rem .5rem 0;border-top:1px solid var(--rule);color:var(--muted);font-size:.75rem;line-height:1.6;overflow-wrap:anywhere}
.docs-site .page.documentation{padding-top:2.5rem}
.reader ol{margin:.875rem 0;padding-left:1.25rem;list-style:decimal}
.reader>header+div>h3:first-child,.reader>header+h3,.reader>.callout+h3{margin-top:2rem}
.reader .limit{color:var(--muted);font-size:.8125rem}
.reader figure{margin:.875rem 0 1.5rem}
.reader figure img{width:100%;border:1px solid var(--rule);border-radius:10px;background:var(--surface)}
.reader figcaption{margin-top:.5rem;color:var(--muted);font-size:.8125rem;line-height:1.5}
.rail-links a{display:block;padding:.25rem 0;color:var(--muted);text-decoration:none;transition:color .12s}
.rail-links a:hover{color:var(--ink)}
.evidence .evidence-status{color:var(--ink);font-weight:500;margin-bottom:.5rem}
.evidence .evidence-limit{color:var(--muted);margin-bottom:.5rem}
.evidence .code{margin-top:.5rem}
.evidence .code pre{max-height:16rem;font-size:.75rem}
.empty{padding:2rem 0;color:var(--muted)}
.graph{margin:1.25rem 0;padding:1rem;border:1px solid var(--rule);border-radius:10px;background:var(--surface);font-size:.8125rem}
.graph .nodes,.graph .edge{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
.graph .edge{margin-top:.75rem}
.graph a{padding:.25rem .625rem;border:1px solid var(--rule);border-radius:6px;background:var(--bg);color:var(--ink);text-decoration:none}
.graph a:hover{border-color:var(--muted)}
.graph small{padding:0 .375rem;border-bottom:2px solid var(--rule-strong);color:var(--muted)}
.graph .inferred small{border-bottom-style:dashed}
.graph .unverified small{border-bottom-style:dotted}
.graph details{margin-top:1rem;color:var(--muted)}
.graph details ul{display:flex;flex-wrap:wrap;gap:.375rem;margin-top:.5rem}
.site-footer{max-width:42rem;margin-top:4rem;padding-top:1.25rem;border-top:1px solid var(--rule);color:var(--muted);font-size:.8125rem}
.site-footer p+p{margin-top:.25rem}
`;
