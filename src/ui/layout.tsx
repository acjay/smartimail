import type { Child } from "hono/jsx";
import { raw } from "hono/html";

const CSS = `
:root { --fg:#1d1d1f; --muted:#6e6e73; --line:#e5e5ea; --bg:#fff; --soft:#f5f5f7;
  --hi:#0a7d32; --hi-bg:#e3f5e9; --mid:#8a6100; --mid-bg:#fdf1d6; --unsure:#7a3db8; --accent:#0060df; }
@media (prefers-color-scheme: dark) { :root { --fg:#f2f2f7; --muted:#a1a1a6; --line:#38383a; --bg:#1c1c1e; --soft:#2c2c2e;
  --hi:#5fd38a; --hi-bg:#1f3a28; --mid:#f2c255; --mid-bg:#3d3220; --unsure:#c79bff; --accent:#5aa2ff; } }
* { box-sizing: border-box; }
body { margin:0; font:14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
header { display:flex; gap:16px; align-items:baseline; padding:12px 20px; border-bottom:1px solid var(--line); }
header a { color:var(--fg); text-decoration:none; font-weight:600; }
main { padding:16px 20px 60px; max-width:1200px; }
a { color:var(--accent); }
h1 { font-size:18px; margin:0 0 4px; } h2 { font-size:15px; margin:24px 0 8px; }
.muted { color:var(--muted); } .small { font-size:12px; }
table { border-collapse:collapse; width:100%; }
th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-weight:600; font-size:12px; color:var(--muted); }
tr.row:hover { background:var(--soft); }
.subject { font-weight:500; } .from { white-space:nowrap; max-width:200px; overflow:hidden; text-overflow:ellipsis; }
.when { white-space:nowrap; color:var(--muted); font-variant-numeric:tabular-nums; }
.chip { display:inline-block; padding:1px 7px; margin:1px 2px; border-radius:10px; font-size:12px; white-space:nowrap;
  background:var(--soft); color:var(--muted); border:1px solid transparent; }
.chip.hi { background:var(--hi-bg); color:var(--hi); } .chip.mid { background:var(--mid-bg); color:var(--mid); }
.chip.unsure { border:1px dashed var(--unsure); color:var(--unsure); background:transparent; }
.bar { display:inline-block; height:8px; background:var(--accent); border-radius:2px; vertical-align:middle; }
.bartrack { display:inline-block; width:160px; height:8px; background:var(--soft); border-radius:2px; vertical-align:middle; margin-right:6px; }
.dist { width:auto; } .dist td { border:none; padding:1px 8px 1px 0; font-size:13px; }
.toolbar { display:flex; gap:8px; align-items:center; margin:8px 0 16px; flex-wrap:wrap; }
button { font:inherit; padding:4px 10px; border-radius:6px; border:1px solid var(--line); background:var(--soft); color:var(--fg); cursor:pointer; }
pre { background:var(--soft); padding:10px; overflow:auto; font-size:12px; border-radius:6px; }
details summary { cursor:pointer; color:var(--muted); }
.stats { display:flex; gap:24px; margin:8px 0; } .stats div b { display:block; font-size:16px; }
`;

// Render <time> elements in the viewer's local time zone.
const LOCAL_TIME = `document.querySelectorAll('time[datetime]').forEach(t => {
  const d = new Date(t.getAttribute('datetime')); if (isNaN(d)) return;
  t.textContent = t.dataset.long ? d.toLocaleString() :
    (Date.now() - d < 864e5 ? d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : d.toLocaleDateString([], {month:'short', day:'numeric'}));
});`;

export function Layout(props: { title: string; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.title} · Smartimail</title>
        <style>{raw(CSS)}</style>
      </head>
      <body>
        <header>
          <a href="/messages">Smartimail</a>
          <a class="muted" href="/messages" style="font-weight:400">Messages</a>
          <a class="muted" href="/api/status" style="font-weight:400">Status</a>
        </header>
        <main>{props.children}</main>
        <script>{raw(LOCAL_TIME)}</script>
      </body>
    </html>
  );
}

export const Time = (p: { iso: string | null; long?: boolean }) =>
  p.iso ? (
    <time datetime={p.iso} data-long={p.long ? "1" : undefined}>
      {p.iso}
    </time>
  ) : (
    <span class="muted">—</span>
  );

export const pct = (p: number) => `${Math.round(p * 100)}%`;

export function Bar(p: { value: number }) {
  return (
    <span class="bartrack">
      <span class="bar" style={`width:${Math.max(0, Math.min(1, p.value)) * 100}%`} />
    </span>
  );
}
