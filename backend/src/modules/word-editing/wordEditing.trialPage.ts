// The trial's one page. Everything it shows comes from ./state and is written
// with textContent, so nothing a client sent can become markup.

export function trialPage(nonce: string): string {
    return `<!doctype html>
<html lang="cs">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zkouška: úpravy ve Wordu</title>
<style nonce="${nonce}">
:root { color-scheme: light; --line: #e5e7eb; --muted: #6b7280; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #111827; font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { font-size: 22px; margin: 0 0 4px; }
h2 { font-size: 16px; margin: 32px 0 8px; }
p { margin: 0 0 8px; }
.muted { color: var(--muted); }
.file { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; margin-top: 10px; cursor: default; user-select: none; }
.file:hover { background: #f9fafb; }
.file:focus-visible, button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
.name { font-weight: 600; overflow-wrap: anywhere; }
.grow { flex: 1; min-width: 0; }
.lock { color: #dc2626; display: inline-flex; vertical-align: -3px; margin-left: 6px; }
button { font: inherit; font-size: 14px; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line); background: #fff; cursor: pointer; }
button:hover { background: #f3f4f6; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: 500; }
.after { margin-top: 20px; }
.bad { color: #b91c1c; }
[hidden] { display: none !important; }
</style>
</head>
<body>
<main>
<h1>Úpravy ve Wordu</h1>
<p class="muted">Dvojklikem na soubor se otevře Word. Uprav text, ulož a zavři. Na Macu použij soubor pro Mac.</p>
<div id="files"></div>
<p id="problem" class="bad" role="alert" hidden>Stav se nepodařilo načíst. Zkouším to znovu.</p>
<h2>Co Word poslal</h2>
<div class="scroll"><table>
<thead><tr><th>Čas</th><th>Odkud</th><th>Požadavek</th><th>Odpověď</th><th>Co se stalo</th></tr></thead>
<tbody id="events"></tbody></table></div>
<p id="none" class="muted">Zatím nic.</p>
<p class="after"><button type="button" id="reset">Začít znovu</button></p>
</main>
<script nonce="${nonce}">
"use strict";
const files = document.getElementById("files");
const events = document.getElementById("events");
const time = (iso) => new Date(iso).toLocaleTimeString("cs-CZ");
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
function openInWord(name) {
  location.href = "ms-word:ofe|u|" + new URL(encodeURIComponent(name), location.href).href;
}
function lockIcon(lock) {
  const label = "Upravuje " + (lock.owner || lock.client) + " od " + time(lock.since);
  const icon = el("span", "lock");
  icon.title = label;
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", label);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4");
  svg.append(path);
  icon.append(svg);
  return icon;
}
async function post(path) {
  await fetch(path, { method: "POST" }).catch(() => {});
  shown = "";
  await refresh();
}
function render(state) {
  files.replaceChildren(...state.documents.map((item) => {
    const row = el("div", "file");
    row.addEventListener("dblclick", () => openInWord(item.name));
    const text = el("div", "grow");
    const name = el("div", "name", item.name);
    if (item.lock) name.append(lockIcon(item.lock));
    const last = item.versions[item.versions.length - 1];
    text.append(name, el("div", "muted", "Verze " + last.number + ", " + (last.number === 1 ? "původní" : "uložena " + time(last.saved_at))));
    const actions = el("div", "actions");
    const open = el("button", "", "Otevřít ve Wordu");
    open.type = "button";
    open.addEventListener("click", () => openInWord(item.name));
    open.addEventListener("dblclick", (event) => event.stopPropagation());
    if (item.lock) {
      const release = el("button", "", "Zrušit rezervaci");
      release.type = "button";
      release.addEventListener("click", () => post(encodeURIComponent(item.name) + "/release"));
      release.addEventListener("dblclick", (event) => event.stopPropagation());
      actions.append(release);
    }
    actions.append(open);
    row.append(text, actions);
    return row;
  }));
  events.replaceChildren(...state.events.slice().reverse().map((event) => {
    const row = el("tr");
    row.title = event.userAgent;
    row.append(el("td", "", time(event.at)), el("td", "", event.client), el("td", "", event.method + " " + event.target), el("td", event.status >= 400 ? "bad" : "", String(event.status)), el("td", "", event.note));
    return row;
  }));
  document.getElementById("none").hidden = state.events.length > 0;
}
let shown = "";
async function refresh() {
  try {
    const response = await fetch("state", { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    const body = await response.text();
    // Redraw only on a change: a redraw between two clicks loses the double click.
    if (body !== shown) { render(JSON.parse(body)); shown = body; }
    document.getElementById("problem").hidden = true;
  } catch { document.getElementById("problem").hidden = false; }
}
document.getElementById("reset").addEventListener("click", () => post("reset"));
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 3000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
</script>
</body>
</html>`;
}
