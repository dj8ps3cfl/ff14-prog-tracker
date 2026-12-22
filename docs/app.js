// 開荒進度網頁：搜尋角色、角色頁（各副本進度、開荒曲線、每一場 pull）、團滅分析
// 網址格式：#/ 首頁，#/p/<伺服器>/<角色名> 角色頁，#/analyze[/<report code>] 團滅分析，#/guides[/<影片 id>] 攻略翻譯，
// #/replay/<report code>[?v=<影片 id>&t0=<對齊時間>&fight=<場次>] 影片復盤
import {
  CN_NAME_MARK,
  NON_DAMAGE_DEATH,
  analyzeReport,
  applyBossHp,
  applyPhaseMarkers,
  bossHpSegment,
  countsAsKill,
  hasUntranslatedAbilities,
  parseReportCode,
  pendingBossHp,
  phaseMarkerAbilities,
  summarizeDungeonBoss,
} from './analysis.js';
import { renderGuidesPage } from './guides.js';
import { renderReplayPage } from './replay.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const API_BASE = LOCAL ? 'http://127.0.0.1:8811' : 'https://ff14-prog-api.dj8ps3cfl.workers.dev';

const RECENT_KEY = 'recent-players';
const RECENT_LIMIT = 8;
const SEARCH_DELAY = 250;

// FFLogs 職業名 → 縮寫與職能
const JOBS = {
  Paladin: ['PLD', 'tank'], Warrior: ['WAR', 'tank'], DarkKnight: ['DRK', 'tank'], Gunbreaker: ['GNB', 'tank'],
  WhiteMage: ['WHM', 'healer'], Scholar: ['SCH', 'healer'], Astrologian: ['AST', 'healer'], Sage: ['SGE', 'healer'],
  Monk: ['MNK', 'dps'], Dragoon: ['DRG', 'dps'], Ninja: ['NIN', 'dps'], Samurai: ['SAM', 'dps'],
  Reaper: ['RPR', 'dps'], Viper: ['VPR', 'dps'], Bard: ['BRD', 'dps'], Machinist: ['MCH', 'dps'],
  Dancer: ['DNC', 'dps'], BlackMage: ['BLM', 'dps'], Summoner: ['SMN', 'dps'], RedMage: ['RDM', 'dps'],
  Pictomancer: ['PCT', 'dps'], BlueMage: ['BLU', 'dps'],
};

const SEARCH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" stroke-linecap="round" /></svg>`;
const CRYSTAL_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1 19 9 12 23 5 9Z" fill="currentColor" /></svg>`;
const LINK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" stroke-linecap="round" /><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" stroke-linecap="round" /></svg>`;
const SHARE_ICON =`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" stroke-linecap="round" /></svg>`;
const CHECK_ICON =`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="m5 12 5 5 9-10" stroke-linecap="round" stroke-linejoin="round" /></svg>`;

const app = document.getElementById('app');
let encounters = [];
let renderToken = 0;

// ---------- 工具 ----------

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(path) {
  const res = await fetch(API_BASE + path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
  return body;
}

const dateFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const fmtDate = (ms) => dateFmt.format(ms);
const fmtDateTime = (ms) => dateTimeFmt.format(ms);
const fmtDuration = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const fmtPct = (v) => `${v.toFixed(1)}%`;

const playerHash = (server, name) => `#/p/${encodeURIComponent(server)}/${encodeURIComponent(name)}`;

// 進度描述，例如「通關」、「P2 · Boss 剩 42.6%」
function progressLabel(p) {
  if (p.kill) return '通關';
  const parts = [];
  if (p.stage) parts.push(`打到${p.stage}`);
  if (p.phase) parts.push(`P${p.phase}${p.intermission ? ' 轉場' : ''}`);
  if (p.boss != null) parts.push(`Boss 剩 ${fmtPct(p.boss)}`);
  return parts.join(' · ') || '滅團';
}

// fightPercentage 是「還剩多少」，進度條要顯示「打了多少」
const progressWidth = (p) => (p.kill ? 100 : Math.max(2, 100 - (p.pct ?? 100)));

const shortName = (e) => (e.category === '零式' ? e.name.split(' ')[0] : e.name);

function jobBadge(job) {
  const [abbr, role] = JOBS[job] ?? [job ?? '?', ''];
  return `<span class="job ${role}" title="${escapeHtml(job ?? '')}">${escapeHtml(abbr)}</span>`;
}

// ---------- 最近查看（只存在這個瀏覽器） ----------

function loadRecent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? [];
  } catch {
    return [];
  }
}

function saveRecent(player) {
  try {
    const list = loadRecent().filter((p) => !(p.name === player.name && p.server === player.server));
    list.unshift({ name: player.name, server: player.server });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT)));
  } catch {
    // 無痕模式等情況存不了，不影響使用
  }
}

// ---------- 首頁與搜尋 ----------

function renderHome(query = '') {
  const recent = loadRecent();
  app.innerHTML = `
    <section class="hero">
      <p class="hero-eyebrow">FINAL FANTASY XIV · 繁中服</p>
      <h1>你練到哪裡了？</h1>
      <div class="hero-divider">${CRYSTAL_ICON}</div>
      <p class="hero-desc">查詢角色在零式與絕本的開荒進度。沒通關的紀錄也算，每一場都能連到 FFLogs 看死亡紀錄。</p>
      <form class="hero-search" id="hero-search" role="search">
        <label class="search-field">
          ${SEARCH_ICON}
          <input type="search" name="q" placeholder="輸入角色名，例如：乾太" autocomplete="off" aria-label="角色名" value="${escapeHtml(query)}" />
        </label>
      </form>
    </section>
    <div id="results"></div>
    ${recent.length ? `
      <h2 class="section-title">最近查看</h2>
      <div class="recent">
        ${recent.map((p) => `<a class="card" href="${playerHash(p.server, p.name)}">${escapeHtml(p.name)}<span class="server-pill">${escapeHtml(p.server)}</span></a>`).join('')}
      </div>` : ''}
  `;
  const input = app.querySelector('#hero-search input');
  bindSearch(app.querySelector('#hero-search'), input);
  if (query) runSearch(query);
  else input.focus();
}

let searchTimer;
let searchSeq = 0;

function bindSearch(form, input) {
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(input.value), SEARCH_DELAY);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchTimer);
    runSearch(input.value);
  });
}

async function runSearch(raw) {
  const q = raw.trim();
  const box = document.getElementById('results');
  if (!box) return;
  if (!q) {
    box.innerHTML = '';
    return;
  }
  const seq = ++searchSeq;
  try {
    const { players } = await api(`/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return;
    box.innerHTML = players.length
      ? `<h2 class="section-title">搜尋結果</h2><ul class="result-list">${players.map(resultItem).join('')}</ul>`
      : `<p class="notice">找不到名字以「${escapeHtml(q)}」開頭的角色。<br />只收錄出現在公開 FFLogs report 裡的繁中服角色。</p>`;
  } catch (err) {
    if (seq === searchSeq) box.innerHTML = `<p class="notice error">搜尋失敗：${escapeHtml(err.message)}</p>`;
  }
}

function resultItem(p) {
  const byId = new Map(p.encounters.map((e) => [e.id, e]));
  const chips = encounters
    .filter((e) => byId.has(e.id))
    .map((e) => {
      const s = byId.get(e.id);
      const kill = s.kills > 0;
      // bestPct 是整場戰鬥還剩多少（不是 Boss 血量），換成「打了多少」跟進度條一致
      const label = kill ? '通關' : `進度 ${Math.floor(100 - s.bestPct)}%`;
      return `<span class="chip ${kill ? 'kill' : ''}">${escapeHtml(shortName(e))} ${label}</span>`;
    })
    .join('');
  return `
    <li>
      <a class="result card" href="${playerHash(p.server, p.name)}">
        <span class="avatar" aria-hidden="true">${escapeHtml([...p.name][0] ?? '?')}</span>
        <span class="result-who">
          <span class="result-name">${escapeHtml(p.name)}</span>
          <span><span class="server-pill">${escapeHtml(p.server)}</span></span>
        </span>
        <span class="result-chips">${chips}</span>
      </a>
    </li>`;
}

// ---------- 角色頁 ----------

async function renderPlayer(server, name, token) {
  app.innerHTML = '<p class="notice">讀取中…</p>';
  let data;
  try {
    data = await api(`/player?name=${encodeURIComponent(name)}&server=${encodeURIComponent(server)}`);
  } catch (err) {
    if (token !== renderToken) return;
    app.innerHTML =
      err.status === 404
        ? `<p class="notice">找不到 ${escapeHtml(name)}（${escapeHtml(server)}）。<br />只收錄出現在公開 FFLogs report 裡的繁中服角色。</p>`
        : `<p class="notice error">讀取失敗：${escapeHtml(err.message)}</p>`;
    return;
  }
  if (token !== renderToken) return;
  saveRecent(data.player);
  document.title = `${data.player.name}（${data.player.server}）| 開荒進度`;

  // 照副本清單的順序排，並依分類分組
  const order = new Map(encounters.map((e, i) => [e.id, i]));
  const list = [...data.encounters].sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
  const totalPulls = list.reduce((sum, e) => sum + e.pulls, 0);
  const cleared = list.filter((e) => e.kills > 0).length;
  const lastPull = Math.max(...list.map((e) => e.lastPull));
  const groups = [];
  for (const e of list) {
    const category = e.category ?? '其他';
    let g = groups.find((x) => x.category === category);
    if (!g) groups.push((g = { category, items: [] }));
    g.items.push(e);
  }

  app.innerHTML = `
    <section class="player-card card">
      <span class="avatar" aria-hidden="true">${escapeHtml([...data.player.name][0] ?? '?')}</span>
      <div class="player-id">
        <h1>${escapeHtml(data.player.name)}</h1>
        <span class="server-pill">${escapeHtml(data.player.server)}</span>
      </div>
      <div class="player-stats">
        <div class="stat"><b>${list.length}</b><span>副本</span></div>
        <div class="stat"><b>${cleared}</b><span>已通關</span></div>
        <div class="stat"><b>${totalPulls}</b><span>總場數</span></div>
        <div class="stat"><b>${list.length ? fmtDate(lastPull).slice(5) : '-'}</b><span>最近 pull</span></div>
      </div>
    </section>
    ${groups.map((g) => `
      <h2 class="section-title">${escapeHtml(g.category)}</h2>
      <div class="enc-grid">${g.items.map((e) => encounterCard(e, data.player.id)).join('')}</div>
    `).join('')}
  `;
  app.querySelectorAll('[data-pulls]').forEach((btn) => btn.addEventListener('click', () => togglePulls(btn)));
  const byId = new Map(list.map((e) => [String(e.id), e]));
  app.querySelectorAll('[data-share]').forEach((btn) =>
    btn.addEventListener('click', () => shareEncounter(btn, data.player, byId.get(btn.dataset.encounter)))
  );
}

// ---------- 分享 ----------

// 分享用的角色頁網址，中文保留原樣，貼到聊天室比較好讀
const shareUrl = (player) =>
  `${location.origin}${location.pathname}#/p/${player.server}/${player.name.replaceAll(' ', '%20')}`;

function shareText(player, e) {
  const kill = e.kills > 0;
  const lines = [`【${e.name}】${player.name}（${player.server}）`];
  lines.push(
    kill
      ? `✅ 已通關 ${e.kills} 次（首次通關 ${fmtDate(e.firstKill.at)}）`
      : `⚔️ 最佳進度：${progressLabel(e.best)}（整場 ${progressWidth(e.best).toFixed(1)}%）`
  );
  lines.push(`📊 共 ${e.pulls} 場・開荒 ${e.daily.length} 天`);
  if (e.phases?.length) {
    const steps = e.phases.map((p) => `P${p.phase} ${p.reached}`);
    if (kill) steps.push(`通關 ${e.kills}`);
    lines.push(`🧭 各階段到達次數：${steps.join(' → ')}`);
  }
  lines.push(`🔗 ${kill ? '通關那場' : '最佳一場'}的死亡紀錄：${e.best.url}`);
  lines.push(`👉 ${shareUrl(player)}`);
  return lines.join('\n');
}

// 舊的複製方法：在點擊當下同步執行，LINE、Discord 等 App 內建瀏覽器和 iPhone 支援度比 Clipboard API 好
function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  // 16px 避免 iPhone 自動放大；不能設 readonly，否則 iPhone 選不到文字
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px';
  document.body.append(area);
  const previous = document.activeElement;
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  previous?.focus?.({ preventScroll: true });
  return ok;
}

async function copyText(text) {
  if (legacyCopy(text)) return true;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// 兩種複製方法都失敗時，直接把文字顯示出來讓人手動複製
function showShareDialog(text) {
  let dialog = document.getElementById('share-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'share-dialog';
    dialog.className = 'share-dialog card';
    dialog.innerHTML = `
      <p class="share-dialog-title">這個瀏覽器不讓網頁自動複製，請長按或全選下面的文字手動複製：</p>
      <textarea rows="8"></textarea>
      <div class="share-dialog-actions"><button class="btn" type="button" value="close">關閉</button></div>`;
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    document.body.append(dialog);
  }
  const area = dialog.querySelector('textarea');
  area.value = text;
  dialog.showModal();
  area.focus();
  area.select();
}

async function shareEncounter(btn, player, e) {
  if (!e) return;
  const text = shareText(player, e);
  const label = btn.querySelector('.btn-label');
  const ok = await copyText(text);
  if (!ok) {
    showShareDialog(text);
    return;
  }
  btn.classList.add('done');
  label.textContent = '已複製';
  clearTimeout(btn._resetTimer);
  btn._resetTimer = setTimeout(() => {
    btn.classList.remove('done');
    label.textContent = '分享';
  }, 2000);
}

function encounterCard(e, playerId) {
  const kill = e.kills > 0;
  const best = e.best;
  const facts = [
    ['場數', e.pulls],
    ['開荒天數', e.daily.length],
    ['首次 pull', fmtDate(e.firstPull)],
    kill ? ['首次通關', `<a href="${escapeHtml(e.firstKill.url)}" target="_blank" rel="noopener">${fmtDate(e.firstKill.at)}</a>`] : ['最近 pull', fmtDate(e.lastPull)],
  ];
  if (kill) facts.splice(1, 0, ['通關次數', e.kills]);

  return `
    <article class="enc card ${kill ? 'is-kill' : ''}">
      <div class="enc-head">
        <h3>${escapeHtml(e.name ?? `副本 ${e.id}`)}</h3>
        <span class="status ${kill ? 'kill' : ''}">${kill ? CHECK_ICON : ''}${escapeHtml(progressLabel(best))}</span>
      </div>
      <div class="bar ${kill ? 'kill' : ''}" role="img" aria-label="整場戰鬥進度 ${progressWidth(best).toFixed(0)}%">
        <span style="width:${progressWidth(best)}%"></span>
      </div>
      <div class="bar-caption">
        <span>${kill ? '已通關' : '最佳進度'}</span>
        <span>${kill ? '100%' : `${progressWidth(best).toFixed(1)}%`}</span>
      </div>
      <dl class="facts">
        ${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}
      </dl>
      ${phaseChart(e)}
      ${progressChart(e.daily)}
      <div class="enc-actions">
        <a href="${escapeHtml(best.url)}" target="_blank" rel="noopener">${kill ? '通關那場' : '最佳一場'}的死亡紀錄 ↗</a>
        <span class="enc-buttons">
          <button class="btn" type="button" data-share data-encounter="${e.id}" title="把這個副本的戰績複製到剪貼簿">${SHARE_ICON}<span class="btn-label">分享</span></button>
          <button class="btn" type="button" aria-expanded="false" data-pulls data-player="${playerId}" data-encounter="${e.id}">所有 pull・${e.pulls} 場</button>
        </span>
      </div>
      <div class="pulls" hidden></div>
    </article>`;
}

// 各階段到達次數的橫條圖，長度是佔總場數的比例
// e.phases 的每一項可以帶 label（例如迷宮的「一王 Ketuduke」），沒有的話顯示 P1、P2…
function phaseChart(e) {
  if (!e.phases?.length) return '';
  const wide = e.phases.some((p) => p.label);
  // wiped 是 null 代表「通關」那一列
  const row = (label, count, wiped) => {
    const note = wiped === null ? `通關 ${count} 次` : `到達 ${label} ${count} 次，在這裡滅團 ${wiped} 次`;
    return `
      <div class="phase-row ${wiped === null ? 'kill' : ''}" title="${escapeHtml(note)}">
        <span class="phase-label">${escapeHtml(label)}</span>
        <span class="phase-bar"><span style="width:${count ? Math.max(1, (count / e.pulls) * 100) : 0}%"></span></span>
        <span class="phase-num">${count} 次${wiped === null ? '' : `<span class="phase-wiped"> · 滅 ${wiped}</span>`}</span>
      </div>`;
  };
  return `
    <div class="sub-title">各階段到達次數</div>
    <div class="phases ${wide ? 'wide' : ''}">
      ${e.phases.map((p) => row(p.label ?? `P${p.phase}`, p.reached, p.wiped)).join('')}
      ${row('通關', e.kills, null)}
    </div>`;
}

let chartSeq = 0;

// 每日最佳進度的折線圖，橫軸依實際日期間隔
function progressChart(daily) {
  if (daily.length < 2) return '';
  // 寬度接近卡片實際寬度，座標文字才不會被縮得太小
  const W = 400;
  const H = 110;
  const pad = { l: 34, r: 8, t: 8, b: 20 };
  const day = (d) => Date.parse(`${d}T00:00:00+08:00`);
  const t0 = day(daily[0].date);
  const span = Math.max(1, day(daily.at(-1).date) - t0);
  const x = (d) => pad.l + ((day(d) - t0) / span) * (W - pad.l - pad.r);
  const y = (progress) => pad.t + (1 - progress / 100) * (H - pad.t - pad.b);
  const pts = daily.map((d) => ({ ...d, progress: d.kills > 0 ? 100 : 100 - d.bestPct }));

  const grid = [0, 50, 100]
    .map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" /><text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`)
    .join('');
  const line = pts.map((p) => `${x(p.date).toFixed(1)},${y(p.progress).toFixed(1)}`).join(' ');
  // 折線下方的漸層填色
  const area = `${x(pts[0].date).toFixed(1)},${y(0)} ${line} ${x(pts.at(-1).date).toFixed(1)},${y(0)}`;
  const gradientId = `area-${++chartSeq}`;
  const dots = pts
    .map((p) => {
      const label = p.kills > 0 ? `通關 ${p.kills} 次` : `最佳進度 ${p.progress.toFixed(1)}%`;
      return `<circle class="dot ${p.kills > 0 ? 'kill' : ''}" cx="${x(p.date).toFixed(1)}" cy="${y(p.progress).toFixed(1)}" r="4"><title>${p.date.slice(5)}：${p.pulls} 場，${label}</title></circle>`;
    })
    .join('');
  const labels = [pts[0], pts.at(-1)]
    .map((p, i) => `<text class="axis" x="${x(p.date)}" y="${H - 4}" text-anchor="${i ? 'end' : 'start'}">${p.date.slice(5).replace('-', '/')}</text>`)
    .join('');

  return `
    <div class="sub-title">每日最佳進度</div>
    <div class="chart">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="每日最佳進度折線圖">
        <defs>
          <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
            <stop class="area-top" offset="0" /><stop class="area-bottom" offset="1" />
          </linearGradient>
        </defs>
        ${grid}<polygon points="${area}" fill="url(#${gradientId})" /><polyline class="line" points="${line}" />${dots}${labels}
      </svg>
    </div>`;
}

async function togglePulls(btn) {
  const box = btn.closest('.enc').querySelector('.pulls');
  if (!box.hidden) {
    box.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  box.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  if (!box.dataset.loaded) {
    box.dataset.loaded = '1';
    box.innerHTML = `
      <table class="pull-table">
        <thead><tr><th>時間</th><th>職業</th><th>結果</th><th class="num hide-sm">時長</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
      <div class="pulls-more"></div>`;
    await loadPulls(box, btn.dataset.player, btn.dataset.encounter);
  }
}

async function loadPulls(box, player, encounter, before) {
  const more = box.querySelector('.pulls-more');
  more.innerHTML = '<span class="phase-wiped">讀取中…</span>';
  try {
    const { pulls, next } = await api(
      `/pulls?player=${player}&encounter=${encounter}${before ? `&before=${encodeURIComponent(before)}` : ''}`
    );
    box.querySelector('tbody').insertAdjacentHTML(
      'beforeend',
      pulls
        .map(
          (p) => `
          <tr>
            <td>${fmtDateTime(p.at)}</td>
            <td>${jobBadge(p.job)}</td>
            <td class="result-cell ${p.kill ? 'kill' : ''}">${escapeHtml(progressLabel(p))}</td>
            <td class="num hide-sm">${fmtDuration(p.duration)}</td>
            <td class="num"><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener"><span class="hide-sm">死亡</span>紀錄 ↗</a></td>
          </tr>`
        )
        .join('')
    );
    more.innerHTML = next ? '<button class="btn" type="button">載入更多</button>' : '';
    more.querySelector('button')?.addEventListener('click', () => loadPulls(box, player, encounter, next));
  } catch (err) {
    more.innerHTML = `<span class="notice error">讀取失敗：${escapeHtml(err.message)}</span>`;
  }
}

// ---------- 團滅分析 ----------

const fmtClock = (ms) => fmtDuration(Math.max(0, Math.round(ms / 1000)));
const reportUrl = (code) => `https://www.fflogs.com/reports/${code}`;

// 技能編號 → 中文名稱的對照表（約 300KB），只有分析結果裡有英文技能名稱時才載入，載入一次就重複使用
let actionNames = null;
function loadActionNames() {
  // ?v= 在對照表格式改變時換掉，避免瀏覽器用到舊格式的快取
  actionNames ??= fetch('data/action-names.json?v=2')
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  return actionNames;
}

function renderAnalyzePage(code, token) {
  document.title = '團滅分析 | 開荒進度';
  app.innerHTML = `
    <section class="hero compact">
      <p class="hero-eyebrow">FFLOGS REPORT</p>
      <h1>團滅分析</h1>
      <div class="hero-divider">${CRYSTAL_ICON}</div>
      <p class="hero-desc">貼上 FFLogs 的 report 網址，整理出每一場打到哪裡、怎麼滅的，以及最常死在哪個機制。</p>
      <form class="analyze-form" id="analyze-form">
        <label class="search-field">
          ${LINK_ICON}
          <input name="url" placeholder="https://www.fflogs.com/reports/..." autocomplete="off" aria-label="FFLogs report 網址"
            value="${code ? escapeHtml(reportUrl(code)) : ''}" />
        </label>
        <button class="btn btn-primary" type="submit">分析</button>
      </form>
      <p class="form-error" id="analyze-error" hidden></p>
    </section>
    <div id="analysis"></div>`;

  const form = app.querySelector('#analyze-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const parsed = parseReportCode(form.url.value);
    const error = app.querySelector('#analyze-error');
    if (!parsed) {
      error.textContent = '看不懂這個網址，請貼上像 https://www.fflogs.com/reports/AbCd1234EfGh5678 這樣的 report 網址';
      error.hidden = false;
      return;
    }
    error.hidden = true;
    // 換成帶代碼的網址，分析結果可以直接分享
    if (location.hash !== `#/analyze/${parsed}`) location.hash = `#/analyze/${parsed}`;
    else runAnalysis(parsed, renderToken);
  });
  if (code) runAnalysis(code, token);
  else form.url.focus();
}

async function fetchReport(code) {
  const body = await api(`/analyze?code=${code}`);
  const report = body.data?.reportData?.report;
  if (report) {
    await Promise.all([fixPhases(report), loadAllDeaths(report)]);
    return report;
  }
  const reason = body.errors?.[0]?.message ?? '';
  throw new Error(
    /permission|private|exist/i.test(reason) || !reason
      ? '找不到這份 report，可能是 private、已刪除，或網址打錯了'
      : reason
  );
}

// FFLogs 的死亡表一次最多 200 筆。滿 200 筆時，最後一場可能只拿到一部分，
// 丟掉那場、從那場的開打時間再查下一頁，直到不滿 200 筆
const DEATHS_PAGE = 200;
async function loadAllDeaths(report) {
  const entries = report.table?.data?.entries;
  if (!entries || entries.length < DEATHS_PAGE) return;
  const startOf = new Map(report.fights.map((f) => [f.id, f.startTime]));
  let page = entries;
  const all = [];
  while (page.length >= DEATHS_PAGE) {
    const firstFight = Math.min(...page.map((e) => e.fight));
    const lastFight = Math.max(...page.map((e) => e.fight));
    // 一場就超過 200 筆（不太可能）時沒辦法再分頁，就用這些
    if (firstFight === lastFight || !startOf.has(lastFight)) break;
    all.push(...page.filter((e) => e.fight < lastFight));
    try {
      const body = await api(`/deaths?code=${report.code}&start=${startOf.get(lastFight)}`);
      page = body.data?.reportData?.report?.table?.data?.entries ?? [];
    } catch {
      return; // 下一頁查不到就維持原本的 200 筆
    }
  }
  all.push(...page);
  report.table.data.entries = all;
}

// FFLogs 沒判斷出階段的副本（例如繁中服的絕巴哈），用 Boss 招式的施法時間自己判斷。查不到就維持原樣
async function fixPhases(report) {
  const abilities = phaseMarkerAbilities(report);
  if (!abilities.length) return;
  try {
    const events = [];
    let start = 0;
    do {
      const body = await api(`/phase-events?code=${report.code}&a=${abilities.join(',')}${start ? `&start=${start}` : ''}`);
      const page = body.data?.reportData?.report?.events;
      if (!page) break;
      events.push(...page.data);
      start = page.nextPageTimestamp;
    } while (start);
    applyPhaseMarkers(report, events);
  } catch {
    // 只影響階段顯示，分析照樣能做
  }
}

async function runAnalysis(code, token) {
  const box = document.getElementById('analysis');
  box.innerHTML = '<p class="notice">向 FFLogs 讀取中…場次很多的 report 可能要十幾秒</p>';
  let report;
  try {
    report = await fetchReport(code);
  } catch (err) {
    if (token === renderToken) box.innerHTML = `<p class="notice error">${escapeHtml(err.message)}</p>`;
    return;
  }
  // 對照表載入失敗就顯示原本的英文名稱，不影響分析
  const names = hasUntranslatedAbilities(report) ? await loadActionNames() : null;
  if (token !== renderToken) return;
  const result = analyzeReport(report, names);
  if (!result.pulls.length) {
    box.innerHTML = '<p class="notice">這份 report 裡沒有 Boss 戰。</p>';
    return;
  }
  document.title = `${report.title} 團滅分析 | 開荒進度`;
  box.innerHTML = analysisView(report, result);

  // 好幾隻王時用分頁切換，預設顯示打最多場的那隻
  const bosses = result.bosses;
  const attempts = bosses.flatMap((b) => b.dungeonBosses.flatMap((d) => d.attempts));
  let hpState = pendingBossHp(attempts).length ? 'loading' : 'done';
  let current;
  const show = (encounterID) => {
    current = encounterID;
    const boss = bosses.find((b) => b.encounterID === encounterID);
    box.querySelector('#boss-view').innerHTML = bossView(report.code, boss, hpState);
    const section = box.querySelector('#dungeon-bosses');
    if (section) fillDungeonBossCards(section, boss, hpState);
    box.querySelectorAll('[data-boss]').forEach((tab) => {
      const selected = Number(tab.dataset.boss) === encounterID;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-selected', String(selected));
    });
  };
  box.querySelectorAll('[data-boss]').forEach((tab) => tab.addEventListener('click', () => show(Number(tab.dataset.boss))));

  // 改「剩 X% 以下算擊倒」時，只重畫那隻王的統計，不動輸入框
  box.addEventListener('input', (event) => {
    const input = event.target.closest('.dboss-threshold input');
    if (!input) return;
    const card = input.closest('.dboss');
    const d = bosses.find((b) => b.encounterID === current).dungeonBosses[Number(card.dataset.index)];
    const value = Number(input.value);
    setKillThreshold(d.label, Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0);
    fillDungeonBossCard(card, d, hpState);
  });
  show(bosses.reduce((a, b) => (b.pulls.length > a.pulls.length ? b : a)).encounterID);

  // 迷宮各王的血量另外查，查完只重填統計和明細（保留輸入框和展開的明細）
  if (hpState === 'loading') {
    hpState = await loadBossHp(report.code, attempts).then(() => 'done', () => 'error');
    const section = box.querySelector('#dungeon-bosses');
    if (token !== renderToken || !section) return;
    fillDungeonBossCards(section, bosses.find((b) => b.encounterID === current), hpState);
  }
}

// 先查每次挑戰結束前 10 秒，結束前一段時間沒人打王（例如人都倒了）的再用 60 秒查一次
const BOSS_HP_BATCH = 80;
async function loadBossHp(code, attempts) {
  for (const seconds of [10, 60]) {
    const pending = pendingBossHp(attempts);
    for (let i = 0; i < pending.length; i += BOSS_HP_BATCH) {
      const batch = pending.slice(i, i + BOSS_HP_BATCH);
      applyBossHp(batch, await api(`/boss-hp?code=${code}&w=${seconds}&s=${batch.map(bossHpSegment).join(',')}`));
    }
  }
}

// 每隻王「剩 X% 以下算擊倒」的門檻，依王的名稱記在這個瀏覽器裡
const KILL_THRESHOLD_KEY = 'dungeonKillThresholds';
let killThresholds = {};
try {
  killThresholds = JSON.parse(localStorage.getItem(KILL_THRESHOLD_KEY)) ?? {};
} catch {}
const killThreshold = (label) => killThresholds[label] ?? 0;
function setKillThreshold(label, value) {
  killThresholds = { ...killThresholds, [label]: value };
  try {
    localStorage.setItem(KILL_THRESHOLD_KEY, JSON.stringify(killThresholds));
  } catch {}
}

function attemptResult(a, hpState, threshold) {
  if (a.kill) return '擊倒';
  if (a.hp !== undefined) return `剩 ${fmtPct(a.hp)}${countsAsKill(a, threshold) ? '（算擊倒）' : ''}`;
  return hpState === 'loading' ? '查詢中…' : '—';
}

// 迷宮裡每隻王一張卡片：門檻輸入框固定，統計、長條、明細由 fillDungeonBossCard 填（改門檻時只重畫這些）
function dungeonBossCards(code, boss) {
  return boss.dungeonBosses
    .map((d, i) => `
      <div class="card dboss" data-index="${i}">
        <div class="dboss-head">
          <h4>${escapeHtml(d.label)}</h4>
          <span class="dboss-status"></span>
        </div>
        <label class="dboss-threshold">剩
          <input type="number" min="0" max="100" step="0.1" inputmode="decimal" value="${killThreshold(d.label) || ''}" placeholder="0" aria-label="${escapeHtml(d.label)} 剩多少 % 以下算擊倒">
          % 以下也算擊倒
        </label>
        <div class="player-stats boss-stats"></div>
        <div class="attempt-strip" role="img" aria-label="每次挑戰打掉的血量，金色是擊倒"></div>
        <details>
          <summary>每一次挑戰（${d.attempts.length} 次）</summary>
          <div class="table-wrap">
            <table class="pull-table">
              <thead><tr><th>第幾次（場次）</th><th>開打</th><th>結果</th><th class="num">打了</th><th class="num"></th></tr></thead>
              <tbody data-code="${escapeHtml(code)}"></tbody>
            </table>
          </div>
        </details>
      </div>`)
    .join('');
}

function fillDungeonBossCard(card, d, hpState) {
  const threshold = killThreshold(d.label);
  const s = summarizeDungeonBoss(d, threshold);
  const code = card.querySelector('tbody').dataset.code;
  const status = card.querySelector('.dboss-status');
  status.className = `dboss-status status ${s.kills ? 'kill' : ''}`;
  status.innerHTML = s.kills ? `${CHECK_ICON}擊倒 ${s.kills} 次` : s.bestHp !== null ? `最低剩 ${fmtPct(s.bestHp)}` : '未擊倒';
  card.querySelector('.boss-stats').innerHTML = `
    <div class="stat"><b>${s.attempts}</b><span>挑戰</span></div>
    <div class="stat"><b>${s.kills}</b><span>擊倒${s.nearKills ? `（含 ${s.nearKills} 次未打完）` : ''}</span></div>
    <div class="stat"><b>${s.attempts ? Math.round((s.kills / s.attempts) * 100) : 0}%</b><span>擊倒率</span></div>
    <div class="stat"><b>${s.bestHp === null ? '—' : fmtPct(s.bestHp)}</b><span>滅團時最低血量</span></div>`;
  card.querySelector('.attempt-strip').innerHTML = d.attempts
    .map((a) => {
      const height = a.kill ? 100 : a.hp === undefined ? 0 : Math.max(3, 100 - a.hp);
      const cls = countsAsKill(a, threshold) ? `kill${a.kill ? '' : ' near'}` : a.hp === undefined ? 'unknown' : '';
      return `<span class="${cls}" style="height:${height}%" title="#${a.fight}：${attemptResult(a, hpState, threshold)}"></span>`;
    })
    .join('');
  card.querySelector('tbody').innerHTML = d.attempts
    .map((a, i) => `
      <tr>
        <td>${i + 1}<span class="phase-wiped">（#${a.fight}）</span></td>
        <td>${fmtClock(a.at)}</td>
        <td class="result-cell ${countsAsKill(a, threshold) ? 'kill' : ''}">${attemptResult(a, hpState, threshold)}</td>
        <td class="num">${fmtDuration(a.duration)}</td>
        <td class="num"><a href="${escapeHtml(fightUrl(code, a.fight))}" target="_blank" rel="noopener">紀錄 ↗</a></td>
      </tr>`)
    .join('');
}

function fillDungeonBossCards(section, boss, hpState) {
  section.querySelectorAll('.dboss').forEach((card) => fillDungeonBossCard(card, boss.dungeonBosses[Number(card.dataset.index)], hpState));
}

const bossLabel = (boss) => encounters.find((e) => e.id === boss.encounterID)?.name ?? boss.name;

function analysisView(report, result) {
  const bosses = result.bosses;
  return `
    <section class="report-card card">
      <div class="report-head">
        <div>
          <h2>${escapeHtml(report.title)}</h2>
          <p>${escapeHtml(report.zone?.name ?? '')} · ${fmtDate(report.startTime)}</p>
        </div>
        <div class="report-links">
          <a href="#/replay/${report.code}">▶ 影片復盤</a>
          <a href="${reportUrl(report.code)}" target="_blank" rel="noopener">在 FFLogs 開啟 ↗</a>
        </div>
      </div>
      <div class="player-stats">
        <div class="stat"><b>${bosses.length}</b><span>Boss</span></div>
        <div class="stat"><b>${result.pulls.length}</b><span>場數</span></div>
        <div class="stat"><b>${result.wipes}</b><span>滅團</span></div>
        <div class="stat"><b>${result.kills}</b><span>通關</span></div>
      </div>
    </section>

    ${bosses.length > 1 ? `
      <div class="boss-tabs" role="tablist" aria-label="Boss">
        ${bosses.map((b) => `
          <button class="boss-tab" type="button" role="tab" data-boss="${b.encounterID}">
            <span class="boss-tab-name">${escapeHtml(bossLabel(b))}</span>
            <span class="boss-tab-meta ${b.kills ? 'kill' : ''}">${b.kills ? '通關' : escapeHtml(progressLabel(b.best))}・${b.pulls.length} 場</span>
          </button>`).join('')}
      </div>` : ''}
    <div id="boss-view"></div>`;
}

function bossView(code, boss, hpState) {
  return `
    <h2 class="section-title">${escapeHtml(bossLabel(boss))}</h2>
    <div class="player-stats boss-stats">
      <div class="stat"><b>${boss.pulls.length}</b><span>場數</span></div>
      <div class="stat"><b>${boss.wipes}</b><span>滅團</span></div>
      <div class="stat"><b>${boss.kills}</b><span>通關</span></div>
      <div class="stat"><b>${boss.deaths}</b><span>滅團時死亡人次</span></div>
    </div>
    <p class="note">最佳進度：${escapeHtml(progressLabel(boss.best))}</p>
    ${boss.stages.length > 1 ? phaseChart({ phases: boss.stages, pulls: boss.pulls.length, kills: boss.kills }) : ''}

    ${boss.dungeonBosses.length ? `
      <h3 class="sub-title">各王挑戰紀錄</h3>
      <div id="dungeon-bosses" class="dboss-list">${dungeonBossCards(code, boss)}</div>
      ${hpState === 'error' ? '<p class="note">血量查詢失敗，只顯示有沒有擊倒。</p>' : ''}
      <p class="note">血量是每次挑戰結束前最後一下打在王身上時的剩餘血量；結束前一分鐘都沒人打到王的，查不到血量。</p>
    ` : ''}

    ${boss.mechanics.length ? `
      <h3 class="sub-title">最常造成團滅的機制</h3>
      ${mechanicTable(boss.mechanics)}
      <h3 class="sub-title">個人死亡統計</h3>
      ${playerTable(boss.players)}
      <p class="note">排行只計算滅團那幾次的死亡（迷宮重打同一隻王時每次分開算）。死亡次數多不代表失誤（例如坦克沒減傷、補師沒補到、被隊友的機制連帶），請搭配 FFLogs 的死亡紀錄判斷。</p>
      ${boss.mechanics.some((m) => m.ability.endsWith(CN_NAME_MARK)) ? `
        <p class="note">名稱後面有「${CN_NAME_MARK}」的是國服譯名：繁中服的遊戲資料裡還查不到這個技能的官方譯名（新副本常見），遊戲裡的名稱可能不一樣。</p>` : ''}
      ${boss.mechanics.some((m) => m.ability === NON_DAMAGE_DEATH) ? `
        <p class="note">「${NON_DAMAGE_DEATH}」是死前完全沒有受到傷害的死亡，常見的是被擊退或吹出場外、即死類的負面狀態，或暗黑騎士的行屍走肉結束時沒被補滿。</p>` : ''}
    ` : ''}

    <h3 class="sub-title">每一場</h3>
    <ol class="wipe-list">${boss.pulls.map((p) => pullCard(code, p)).join('')}</ol>`;
}

function mechanicTable(mechanics) {
  const rows = mechanics.slice(0, 12);
  return `
    <div class="card table-card">
      <table class="data-table">
        <thead><tr><th>階段</th><th>機制</th><th class="num">造成團滅</th><th class="num">死亡人次</th></tr></thead>
        <tbody>
          ${rows.map((m, i) => `
            <tr>
              <td><span class="phase-tag">${escapeHtml(m.stage)}</span></td>
              <td class="strong">${escapeHtml(m.ability)}</td>
              <td class="num ${i === 0 && m.wipes ? 'hot' : ''}">${m.wipes} 次</td>
              <td class="num">${m.deaths}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function playerTable(players) {
  return `
    <div class="card table-card">
      <table class="data-table">
        <thead><tr><th>玩家</th><th>職業</th><th class="num">死亡</th><th>最常死於</th></tr></thead>
        <tbody>
          ${players.map((p) => `
            <tr>
              <td class="strong">${escapeHtml(p.name)}</td>
              <td>${jobBadge(p.job)}</td>
              <td class="num">${p.deaths} 次</td>
              <td>${escapeHtml(p.topAbility)}<span class="phase-wiped">（${p.topCount}）</span></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// 一次滅團的原因，例如「P2 定住人的意念（5:28 起 10 秒內倒下 3 人）」
function wipeCauseHtml({ cause }) {
  if (!cause) return '<span class="phase-wiped">沒有人倒下（可能是重開或時間到）</span>';
  return (
    `<span class="phase-tag">${escapeHtml(cause.stage)}</span> <b>${escapeHtml(cause.ability)}</b>` +
    (cause.deaths
      ? `<span class="phase-wiped">（${fmtClock(cause.at)} 起 10 秒內倒下 ${cause.deaths} 人）</span>`
      : `<span class="phase-wiped">（${fmtClock(cause.at)} 開始有人倒下）</span>`)
  );
}

function pullCard(code, p) {
  // 迷宮同一場裡滅了好幾次時，每次各一行
  const lines = p.wipes.map((w, i) => [p.wipes.length > 1 ? `第 ${i + 1} 次團滅` : '團滅原因', wipeCauseHtml(w)]);
  return `
    <li class="wipe card ${p.kill ? 'is-kill' : ''}">
      <div class="wipe-head">
        <span class="wipe-no">#${p.id}</span>
        <span class="wipe-time">${fmtDuration(p.duration)}</span>
        <span class="status ${p.kill ? 'kill' : ''}">${p.kill ? CHECK_ICON : ''}${escapeHtml(progressLabel(p.progress))}</span>
      </div>
      ${lines.length ? `<dl class="wipe-lines">${lines.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` : ''}
      ${p.deaths.length ? `
        <details>
          <summary>死亡順序（${p.deaths.length} 人）</summary>
          <ol class="death-order">
            ${p.deaths.map((d) => `<li><span class="t">${fmtClock(d.at)}</span><span class="phase-tag">${escapeHtml(d.stage)}</span> ${jobBadge(d.job)} ${escapeHtml(d.name)} — ${escapeHtml(d.ability)}</li>`).join('')}
          </ol>
        </details>` : ''}
      <div class="enc-actions">
        <a href="${escapeHtml(fightUrl(code, p.id))}" target="_blank" rel="noopener">這場的死亡紀錄 ↗</a>
        <a href="#/replay/${code}?fight=${p.id}">▶ 看影片</a>
      </div>
    </li>`;
}

const fightUrl = (code, fight) => `https://www.fflogs.com/reports/${code}#fight=${fight}&type=deaths`;

// ---------- 路由 ----------

async function route() {
  const token = ++renderToken;
  window.scrollTo(0, 0);
  const analyzeMatch = location.hash.match(/^#\/analyze(?:\/([A-Za-z0-9]{16}))?$/);
  const guidesMatch = location.hash.match(/^#\/guides(?:\/([A-Za-z0-9_-]{11}))?$/);
  const replayMatch = location.hash.match(/^#\/replay\/([A-Za-z0-9]{16})(?:\?(.*))?$/);
  const navActive = analyzeMatch || replayMatch ? 'analyze' : guidesMatch ? 'guides' : '';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === navActive));
  const match = location.hash.match(/^#\/p\/([^/]+)\/(.+)$/);
  if (guidesMatch) {
    await renderGuidesPage(app, guidesMatch[1], () => token === renderToken);
  } else if (replayMatch) {
    await renderReplayPage(app, replayMatch[1], replayMatch[2] ?? '', () => token === renderToken, {
      fetchReport, loadActionNames, api, progressLabel, fmtDuration,
    });
  } else if (analyzeMatch) {
    renderAnalyzePage(analyzeMatch[1], token);
  } else if (match) {
    await renderPlayer(decodeURIComponent(match[1]), decodeURIComponent(match[2]), token);
  } else {
    document.title = '開荒進度 | FFXIV 繁中服';
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '').get('q') ?? '';
    renderHome(q);
  }
}

// 頁首的搜尋框：在首頁直接搜，在其他頁就帶著關鍵字回首頁
const headerForm = document.getElementById('header-search');
headerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = headerForm.q.value.trim();
  if (!q) return;
  headerForm.q.value = '';
  location.hash = `#/?q=${encodeURIComponent(q)}`;
});

window.addEventListener('hashchange', route);

try {
  ({ encounters } = await api('/encounters'));
} catch {
  // 副本清單拿不到只影響排序和標籤，頁面照樣能用
}
route();
