// 影片復盤（#/replay/<report code>?v=<影片 id>&t0=<影片 0:00 的時間>&fight=<場次>）：
// 嵌入 YouTube 實況存檔，列出 report 的每一場，點一下跳到影片裡開打或團滅前的時間點
//
// 對齊只需要一個數字 t0：影片 0:00 對應的真實時間（Unix 毫秒）。
// FFLogs 每場都有絕對時間，所以影片時間 = report 開始時間 + 該場 startTime − t0，倒數和場間休息都不影響。
// t0 的來源依序是：網址、這個瀏覽器記住的、YouTube 的直播開始時間（Worker 的 /video），都沒有就請使用者手動對一次
import { analyzeReport, hasUntranslatedAbilities } from './analysis.js';
import { loadYouTubeApi } from './guides.js';

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 影片時間（秒）→ 1:02:03
function fmtVideoTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const POLL_MS = 500;
const LEADS = [5, 10, 20, 30];
const DEFAULT_LEAD = 10;
const NUDGES = [-5, -1, 1, 5];
const LEAD_KEY = 'replay.leadSeconds';
const SYNC_KEY = 'replay.sync';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// 從貼上的網址取出影片 id：一般網址、youtu.be、直播、嵌入，以及 YouTube 工作室的編輯頁
export function parseVideoId(input) {
  const text = input.trim();
  if (VIDEO_ID.test(text)) return text;
  let url;
  try {
    url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music|studio)\./, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:live|embed|shorts|video)\/([^/]+)/)?.[1];
  }
  return VIDEO_ID.test(id ?? '') ? id : null;
}

// 每份 report 記住最後用的影片，以及每部影片的 t0：{ [code]: { video, t0: { [影片 id]: 毫秒 } } }
function loadSync() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY)) ?? {};
  } catch {
    return {};
  }
}
function saveSync(code, video, t0) {
  try {
    const all = loadSync();
    const entry = all[code] ?? { t0: {} };
    entry.video = video;
    if (t0 !== null) entry.t0[video] = t0;
    all[code] = entry;
    localStorage.setItem(SYNC_KEY, JSON.stringify(all));
  } catch {
    // 無痕模式等情況存不了，網址裡還是有
  }
}

function loadLead() {
  try {
    const n = Number(localStorage.getItem(LEAD_KEY));
    return LEADS.includes(n) ? n : DEFAULT_LEAD;
  } catch {
    return DEFAULT_LEAD;
  }
}

const PLAYER_ERRORS = {
  2: '影片網址不對',
  100: '找不到這部影片，可能已刪除或設為私人（不公開的影片可以用，私人的不行）',
  101: '這部影片不允許嵌入播放，請到 YouTube 工作室打開「允許嵌入」',
  150: '這部影片不允許嵌入播放，請到 YouTube 工作室打開「允許嵌入」',
};

// deps：app.js 提供的 fetchReport、loadActionNames、api、progressLabel、fmtDuration
export async function renderReplayPage(app, code, query, isCurrent, deps) {
  const params = new URLSearchParams(query);
  const saved = loadSync()[code];
  const videoId = parseVideoId(params.get('v') ?? '') ?? saved?.video ?? null;
  const urlT0 = params.get('v') && /^\d{12,14}$/.test(params.get('t0') ?? '') ? Number(params.get('t0')) : null;
  const wantFight = Number(params.get('fight')) || null;

  document.title = '影片復盤 | 開荒進度';
  app.innerHTML = '<p class="notice">向 FFLogs 讀取中…</p>';
  let report;
  try {
    report = await deps.fetchReport(code);
  } catch (err) {
    if (isCurrent()) app.innerHTML = `<p class="notice error">${escapeHtml(err.message)}</p>`;
    return;
  }
  const names = hasUntranslatedAbilities(report) ? await deps.loadActionNames() : null;
  if (!isCurrent()) return;
  const result = analyzeReport(report, names);
  if (!result.pulls.length) {
    app.innerHTML = '<p class="notice">這份 report 裡沒有 Boss 戰。</p>';
    return;
  }
  document.title = `${report.title} 影片復盤 | 開荒進度`;

  const fightById = new Map(report.fights.map((f) => [f.id, f]));
  // 每場開打、結束的真實時間（Unix 毫秒）
  const pulls = result.pulls.map((p) => ({
    ...p,
    start: report.startTime + fightById.get(p.id).startTime,
    end: report.startTime + fightById.get(p.id).endTime,
  }));

  app.innerHTML = `
    <div class="replay-top">
      <div>
        <h1 class="replay-title">影片復盤</h1>
        <p class="note">${escapeHtml(report.title)} · <a href="#/analyze/${code}">回團滅分析</a></p>
      </div>
      <form class="analyze-form" id="replay-form">
        <label class="search-field">
          <input name="url" placeholder="貼上 YouTube 影片網址" autocomplete="off" aria-label="YouTube 影片網址"
            value="${videoId ? `https://youtu.be/${videoId}` : ''}" />
        </label>
        <button class="btn btn-primary" type="submit">載入影片</button>
      </form>
    </div>
    <p class="form-error" id="replay-error" hidden></p>
    ${videoId ? `
      <div class="guide-layout">
        <div class="guide-main">
          <div class="guide-player card"><div id="yt-player"></div></div>
          <section class="replay-sync card" aria-label="時間對齊">
            <p class="replay-status" id="sync-status" role="status"></p>
            <div class="replay-row">
              <span>影片現在的位置是</span>
              <select id="sync-fight" aria-label="場次">
                ${pulls.map((p) => `<option value="${p.id}">#${p.id}</option>`).join('')}
              </select>
              <span>剛開打（倒數完、第一下打到王）</span>
              <button class="btn" type="button" id="sync-set">用這裡對齊</button>
            </div>
            <div class="replay-row" id="sync-nudge">
              <span>微調跳轉位置</span>
              ${NUDGES.map((n) => `<button class="guide-speed-btn" type="button" data-nudge="${n}">${n < 0 ? `早 ${-n} 秒` : `晚 ${n} 秒`}</button>`).join('')}
              <button class="btn" type="button" id="sync-auto">重新自動對齊</button>
            </div>
          </section>
        </div>
        <aside class="guide-side card">
          <div class="guide-head replay-row">
            <strong>${pulls.length} 場</strong>
            <label>跳到團滅前
              <select id="replay-lead">${LEADS.map((s) => `<option value="${s}">${s} 秒</option>`).join('')}</select>
            </label>
          </div>
          <ol class="guide-lines" id="replay-list">
            ${pulls.map((p) => pullRow(p, result.bosses.length > 1, deps)).join('')}
          </ol>
        </aside>
      </div>` : '<p class="notice">貼上這天的實況存檔網址，就可以從每一場直接跳到影片裡的時間點。</p>'}`;

  const errorBox = app.querySelector('#replay-error');
  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  };
  const form = app.querySelector('#replay-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = parseVideoId(form.url.value);
    if (!id) return showError('看不懂這個網址，請貼上 YouTube 影片的網址');
    showError('');
    if (id !== videoId) location.hash = `#/replay/${code}?v=${id}${wantFight ? `&fight=${wantFight}` : ''}`;
  });
  if (!videoId) {
    form.url.focus();
    return;
  }

  // ---------- 對齊狀態 ----------

  let t0 = null;
  let player = null;
  let ready = false;
  let lastJump = null; // 最後一次跳轉的 { id, to }，微調後重跳一次，馬上看得到差別
  const list = app.querySelector('#replay-list');
  const status = app.querySelector('#sync-status');
  const leadSelect = app.querySelector('#replay-lead');
  const nudgeRow = app.querySelector('#sync-nudge');
  const fightSelect = app.querySelector('#sync-fight');
  const rows = new Map([...list.querySelectorAll('[data-fight]')].map((li) => [Number(li.dataset.fight), li]));
  leadSelect.value = String(loadLead());
  if (wantFight && rows.has(wantFight)) fightSelect.value = String(wantFight);

  // 影片裡的秒數；團滅前的時間點不會早於開打
  const videoTime = (p, to) => {
    const at = to === 'end' ? Math.max(p.start, p.end - Number(leadSelect.value) * 1000) : p.start;
    return (at - t0) / 1000;
  };

  function refresh() {
    const duration = ready ? player.getDuration() : 0;
    nudgeRow.querySelectorAll('[data-nudge]').forEach((b) => (b.disabled = t0 === null));
    for (const p of pulls) {
      for (const button of rows.get(p.id).querySelectorAll('[data-to]')) {
        const t = t0 === null ? null : videoTime(p, button.dataset.to);
        const outside = t !== null && (t < 0 || (duration > 0 && t > duration));
        button.disabled = t === null || outside;
        button.title = outside ? '不在這部影片的範圍內' : '';
        button.querySelector('.t').textContent = t === null ? '' : outside ? '影片外' : fmtVideoTime(t);
      }
    }
  }

  function setT0(value, message) {
    t0 = Math.round(value);
    saveSync(code, videoId, t0);
    // 只換網址不重新整理頁面，複製網址就能分享對齊好的結果
    history.replaceState(null, '', `#/replay/${code}?v=${videoId}&t0=${t0}`);
    status.textContent = message;
    refresh();
  }

  function jump(id, to) {
    const p = pulls.find((x) => x.id === id);
    if (!p || t0 === null || !ready) return;
    const t = videoTime(p, to);
    const duration = player.getDuration();
    if (t < 0 || (duration > 0 && t > duration)) return;
    lastJump = { id, to };
    player.seekTo(t, true);
    player.playVideo();
  }

  async function autoSync() {
    status.textContent = '向 YouTube 查詢直播開始時間…';
    let started = null;
    let reason = '這部影片不是直播存檔，沒有開播時間';
    try {
      started = Date.parse((await deps.api(`/video?id=${videoId}`)).actualStartTime ?? '') || null;
    } catch (err) {
      reason = `查不到直播開始時間（${err.message}）`;
    }
    if (!isCurrent()) return;
    if (started) {
      setT0(started, '已用 YouTube 直播開始時間自動對齊。可能差幾秒，可以在下面微調。');
    } else {
      status.textContent = `${reason}。請把影片播到任何一場剛開打的瞬間，選好場次後按「用這裡對齊」，只要對一次。`;
    }
  }

  list.addEventListener('click', (e) => {
    const button = e.target.closest('[data-to]');
    if (button) jump(Number(button.closest('[data-fight]').dataset.fight), button.dataset.to);
  });
  leadSelect.addEventListener('change', () => {
    try {
      localStorage.setItem(LEAD_KEY, leadSelect.value);
    } catch {}
    refresh();
  });
  app.querySelector('#sync-set').addEventListener('click', () => {
    if (!ready) return;
    const p = pulls.find((x) => x.id === Number(fightSelect.value));
    setT0(p.start - player.getCurrentTime() * 1000, `已手動對齊（#${p.id} 開打在影片 ${fmtVideoTime(player.getCurrentTime())}）。`);
  });
  nudgeRow.addEventListener('click', (e) => {
    const button = e.target.closest('[data-nudge]');
    if (!button || t0 === null) return;
    // 跳轉位置要晚一點，t0 就要早一點
    setT0(t0 - Number(button.dataset.nudge) * 1000, '已微調，會記住這次的結果。');
    if (lastJump) jump(lastJump.id, lastJump.to);
  });
  app.querySelector('#sync-auto').addEventListener('click', autoSync);

  // ---------- 載入 ----------

  saveSync(code, videoId, null);
  refresh();
  const known = urlT0 ?? saved?.t0?.[videoId] ?? null;
  const synced = known !== null ? setT0(known, '已套用先前對齊好的時間。') : autoSync();

  const YT = await loadYouTubeApi();
  if (!isCurrent()) return;
  player = new YT.Player('yt-player', {
    videoId,
    playerVars: { rel: 0, playsinline: 1 },
    events: {
      onReady: async () => {
        ready = true;
        await synced;
        if (!isCurrent()) return;
        refresh();
        // 從團滅分析的某一場點進來，對齊好就直接跳過去
        if (wantFight) {
          jump(wantFight, 'end');
          // 只捲清單，不捲整個頁面
          const row = rows.get(wantFight);
          if (row) list.scrollTop = row.offsetTop - list.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
        }
      },
      onStateChange: refresh, // 影片長度有時要開始播放後才知道
      onError: (e) => showError(PLAYER_ERRORS[e.data] ?? '影片播放失敗'),
    },
  });

  // 標出影片目前播到哪一場
  const timer = setInterval(() => {
    if (!isCurrent()) return clearInterval(timer);
    if (!ready || t0 === null) return;
    const now = t0 + player.getCurrentTime() * 1000;
    for (const p of pulls) rows.get(p.id).classList.toggle('active', now >= p.start && now <= p.end);
  }, POLL_MS);
}

function pullRow(p, showBoss, { progressLabel, fmtDuration }) {
  const cause = p.wipes.at(-1)?.cause;
  return `
    <li class="replay-pull" data-fight="${p.id}">
      <div class="replay-pull-head">
        <span class="wipe-no">#${p.id}</span>
        <span class="wipe-time">${fmtDuration(p.duration)}</span>
        <span class="status ${p.kill ? 'kill' : ''}">${escapeHtml(progressLabel(p.progress))}</span>
      </div>
      ${showBoss ? `<p class="replay-cause">${escapeHtml(p.bossName)}</p>` : ''}
      ${cause ? `<p class="replay-cause"><span class="phase-tag">${escapeHtml(cause.stage)}</span> ${escapeHtml(cause.ability)}</p>` : ''}
      <div class="replay-jumps">
        <button type="button" class="guide-speed-btn" data-to="start">▶ 開打 <span class="t"></span></button>
        <button type="button" class="guide-speed-btn" data-to="end">▶ ${p.kill ? '通關前' : '團滅前'} <span class="t"></span></button>
      </div>
    </li>`;
}
