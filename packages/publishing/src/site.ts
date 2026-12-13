// Static first-party script. The renderer prepends the escaped JSON search index.
export const script = `
const search = document.querySelector('input[type=search]');
const theme = document.querySelector('#theme');
const root = document.documentElement;
try { root.dataset.theme = localStorage.getItem('doc-kun-theme') || ''; } catch {}
theme.addEventListener('click', () => {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('doc-kun-theme',root.dataset.theme); } catch {}
});
document.addEventListener('keydown',event=>{
  if ((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='k') {event.preventDefault();search.focus();}
});
const chapters = [...document.querySelectorAll('main article')];
function filterChapters() {
  const term = search.value.trim().toLowerCase();
  chapters.forEach((chapter, i) => {
    chapter.hidden = !index[i].includes(term);
    document.querySelector('nav a[href="#' + chapter.id + '"]').hidden = chapter.hidden;
  });
  document.getElementById('empty').hidden = chapters.some(chapter => !chapter.hidden);
}
search.addEventListener('input', filterChapters);
document.querySelector('select')?.addEventListener('change', event => {
  if (event.target.value) location.assign(event.target.value);
});
function breadcrumb() {
  const current = chapters.find(chapter => '#' + chapter.id === location.hash) || chapters[0];
  document.querySelectorAll('aside nav a').forEach(a=>{
    if(current && a.hash==='#'+current.id) a.setAttribute('aria-current','location');
    else a.removeAttribute('aria-current');
  });
  document.getElementById('current').textContent = current ? ' / ' + current.querySelector('h2').innerText : '';
}
window.addEventListener('hashchange', breadcrumb);
breadcrumb();
document.querySelectorAll('[data-node]').forEach(node => node.addEventListener('click', () => {
  search.value = '';
  filterChapters();
  const panel = document.getElementById('evidence');
  if (panel) {
    const source = node.closest('figure').querySelector('template[data-panel="' + node.dataset.node + '"]');
    panel.replaceChildren(source.content.cloneNode(true));
    panel.hidden = false;
  }
}));
`;

export const css = `
:root{color-scheme:light dark;--paper:light-dark(#fff,#121211);--ink:light-dark(#242423,#ececea);--muted:light-dark(#60605c,#aaa9a5);--rule:light-dark(#dededa,#343431);--link:light-dark(#096855,#85dabe);--wash:light-dark(#f6f6f4,#20201e)}
:root[data-theme=dark]{color-scheme:dark}
:root[data-theme=light]{color-scheme:light}
#theme{background:var(--wash);border:1px solid var(--rule);border-radius:6px;padding:.55rem .8rem;cursor:pointer;font:inherit;color:inherit;margin-bottom:1rem}
main{min-width:0}
aside{font-size:.9rem}
aside a{text-decoration:none;color:var(--muted)}
aside a[aria-current]{color:var(--link);font-weight:650;border-inline-start:2px solid currentColor;padding-left:.6rem}
aside a:hover,aside a:focus{color:var(--link);text-decoration:underline}
summary{cursor:pointer}
.source{font-size:.8rem;color:var(--muted)}
.source summary{color:var(--link)}
p code{padding:.1em .3em;background:var(--wash);border-radius:4px}
article p{max-width:72ch;line-height:1.8;margin-bottom:.45rem}
article h2{font-size:1.85rem}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
header{border-top:5px solid var(--accent);border-bottom:1px solid var(--rule);padding:2rem max(5vw,calc((100vw - 74rem)/2))}
header img{max-height:4rem}
h1,h2{line-height:1.2;margin:.6em 0;letter-spacing:-.025em}
h1{font-size:clamp(2rem,5vw,3.5rem)}
a{color:var(--link);text-underline-offset:.18em}
:focus-visible{outline:3px solid var(--link);outline-offset:3px}
.layout{max-width:74rem;width:90%;margin:auto;display:grid;grid-template-columns:minmax(14rem,1fr) minmax(0,3fr);gap:5vw}
aside{padding:2rem 0;align-self:start;position:sticky;top:0;max-height:100vh;overflow:auto}
input,select{width:100%;padding:.6em;font:inherit;color:inherit;background:var(--paper);border:1px solid var(--muted);border-radius:.3em}
nav{margin:1.5rem 0;display:grid;gap:.5rem}
article{padding:1.5rem 0;border-bottom:1px solid var(--rule);scroll-margin:1rem}
article:target h2{border-inline-start:.3rem solid var(--accent);padding-left:.6rem}
small,figcaption,footer,.refs{color:var(--muted);font-size:.9rem}
.refs{display:block}
pre{white-space:pre;overflow-x:auto;overflow-wrap:normal;background:var(--wash);border:1px solid var(--rule);border-radius:8px;padding:1rem 1.15rem;margin:1rem 0 1.25rem;font:.875rem/1.7 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:2}
.refs pre,.source pre{white-space:pre-wrap;overflow-wrap:anywhere}
li code,td code{padding:.1em .3em;background:var(--wash);border-radius:4px}
td code{white-space:nowrap;overflow-wrap:normal}
article ul,article ol{max-width:72ch;line-height:1.8;padding-left:1.4rem;margin:.4rem 0 .8rem}
article li{margin:.2rem 0}
article h3{font-size:1.2rem;margin:1.8rem 0 .4rem}
.table{overflow-x:auto;margin:1rem 0 1.25rem}
table{border-collapse:collapse;width:100%;font-size:.95rem}
th,td{border-bottom:1px solid var(--rule);text-align:left;padding:.55rem .75rem;vertical-align:top}
th{font-weight:650;border-bottom-width:2px}
figure{margin:1.5rem 0}
img{max-width:100%;height:auto}
mark{background:#ffde88;color:#302000;padding:.15em .4em}
.graph{padding:1rem;background:var(--wash)}
.nodes,.edge{display:flex;flex-wrap:wrap;align-items:center;gap:.8em}
.nodes a,.edge a{background:var(--paper);padding:.4em .8em;border:1px solid var(--rule);border-radius:.4em}
.edge{margin:1em 0}
.edge small{border-bottom:3px solid currentColor;padding:0 .5rem}
.inferred small{border-bottom-style:dashed}
.unverified small{border-bottom-style:dotted}
footer{padding:2rem 0}
@media(max-width:48rem){.layout{display:block}aside{position:static;max-height:none;padding-bottom:0}}
`;
