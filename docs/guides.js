// 攻略翻譯（#/guides[/<影片 id>]）：嵌入 YouTube 原影片，依播放時間顯示翻成繁中的字卡
// 字卡資料在 data/guides/<影片 id>.json，由 scripts/video-subs/ 從影片截圖辨識後翻譯產生
const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const multiline = (s) => escapeHtml(s).replace(/\n/g, '<br>');
const fmtClock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const CRYSTAL_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1 19 9 12 23 5 9Z" fill="currentColor" /></svg>`;

const POLL_MS = 200;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const SPEED_KEY = "guides.playbackRate";
// 影片大小：拖拉影片右側的把手調整影片寬度（右側字卡列表寬度固定）
const WIDTH_KEY = 'guides.videoWidth';
const DEFAULT_WIDTH = 1232;
const MIN_WIDTH = 360;
let ytApi;
let stopCurrent = () => {};

async function loadJson(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function loadYouTubeApi() {
  ytApi ??= new Promise((resolve) => {
    if (window.YT?.Player) return resolve(window.YT);
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.append(s);
  });
  return ytApi;
}

const findAt = (list, t) => list.findIndex((c) => t >= c.start && t < c.end);

export async function renderGuidesPage(app, id, isCurrent) {
  stopCurrent();
  document.title = '攻略翻譯 | 開荒進度';
  app.innerHTML = `<p class="notice">載入中…</p>`;

  let index;
  try {
    index = await loadJson('data/guides/index.json');
  } catch {
    if (isCurrent()) app.innerHTML = `<p class="notice error">讀不到攻略清單</p>`;
    return;
  }
  if (!isCurrent()) return;
  const videoId = id ?? index.videos[0]?.id;
  let guide;
  try {
    guide = await loadJson(`data/guides/${encodeURIComponent(videoId)}.json`);
  } catch {
    if (isCurrent()) app.innerHTML = `<p class="notice error">找不到這部影片的翻譯</p>`;
    return;
  }
  if (!isCurrent()) return;
  document.title = `${guide.title} | 攻略翻譯`;

  app.innerHTML = `
    <section class="hero compact">
      <p class="hero-eyebrow">日文攻略 · 繁中翻譯</p>
      <h1>攻略翻譯</h1>
      <div class="hero-divider">${CRYSTAL_ICON}</div>
      <p class="hero-desc">把日文攻略影片的字卡翻成繁體中文，跟著影片時間軸顯示。點下方的任何一句可以跳到那個時間。</p>
    </section>
    ${index.videos.length > 1 ? `
      <nav class="guide-picker">
        ${index.videos.map((v) => `<a class="nav-link${v.id === videoId ? ' active' : ''}" href="#/guides/${escapeHtml(v.id)}">${escapeHtml(v.title)}</a>`).join('')}
      </nav>` : ''}
    <div class="guide-layout">
      <div class="guide-main">
        <div class="guide-player-wrap">
          <div class="guide-player card"><div id="yt-player"></div></div>
          <div class="guide-resize" role="separator" aria-orientation="vertical" aria-label="拖拉調整影片大小"
            tabindex="0" title="拖拉調整影片大小（雙擊恢復預設，也可以用左右方向鍵）"></div>
        </div>
        <div class="guide-speed" role="group" aria-label="播放速度">
          <span class="guide-speed-label">播放速度</span>
          ${SPEEDS.map((r) => `<button type="button" class="guide-speed-btn" data-rate="${r}" aria-pressed="false">${r}x</button>`).join('')}
        </div>
        <div class="guide-now card" id="guide-now" aria-live="polite"></div>
      </div>
      <aside class="guide-side card">
        <div class="guide-head">
          <p class="guide-duty">${escapeHtml(guide.duty ?? '')}</p>
          <h2 class="guide-title">${escapeHtml(guide.title)}</h2>
          <p class="guide-title-ja" lang="ja">${escapeHtml(guide.titleJa ?? '')}</p>
          <label class="guide-toggle"><input type="checkbox" id="show-ja" checked /> 顯示日文原文</label>
        </div>
        <ol class="guide-lines" id="guide-lines">
          ${guide.captions.map((c, i) => {
            const sec = guide.sections?.find((s) => c.start >= s.start && c.start < s.end);
            return `
            <li class="guide-line" data-i="${i}" data-t="${c.start}" tabindex="0" role="button">
              <span class="t">${fmtClock(c.start)}</span>
              <div>
                ${sec ? `<span class="phase-tag">${escapeHtml(sec.zh)}</span>` : ''}
                <p class="zh">${multiline(c.zh)}</p>
                <p class="ja" lang="ja">${multiline(c.ja)}</p>
              </div>
            </li>`;
          }).join('')}
        </ol>
        ${guide.glossary?.length ? `
          <details class="guide-glossary">
            <summary>用語對照</summary>
            <dl>${guide.glossary.map((g) => `<dt lang="ja">${escapeHtml(g.ja)}</dt><dd>${escapeHtml(g.zh)}</dd>`).join('')}</dl>
          </details>` : ''}
      </aside>
    </div>`;

  const now = app.querySelector('#guide-now');
  const lines = [...app.querySelectorAll('.guide-line')];
  const showJa = app.querySelector('#show-ja');
  showJa.addEventListener('change', () => app.classList.toggle('hide-ja', !showJa.checked));
  app.classList.remove('hide-ja');

  let player;
  let lastKey = null;
  function update(t) {
    const ci = findAt(guide.captions, t);
    const si = findAt(guide.sections ?? [], t);
    const key = `${ci}|${si}`;
    if (key === lastKey) return;
    lastKey = key;
    const c = guide.captions[ci];
    const s = guide.sections?.[si];
    now.innerHTML = `
      ${s ? `<span class="phase-tag">${escapeHtml(s.zh)}</span>` : ''}
      ${c ? `<p class="zh">${multiline(c.zh)}</p><p class="ja" lang="ja">${multiline(c.ja)}</p>`
          : `<p class="guide-idle">${s ? '' : '（這段沒有字卡）'}</p>`}`;
    lines.forEach((li, i) => li.classList.toggle('active', i === ci));
    const active = lines[ci];
    if (active) {
      const list = active.parentElement;
      const top = active.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + active.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTo({ top: top - 12, behavior: 'smooth' });
      }
    }
  }
  update(0);

  const seek = (t) => {
    if (!player?.seekTo) return;
    player.seekTo(t, true);
    player.playVideo();
    update(t);
  };
  lines.forEach((li) => {
    li.addEventListener('click', () => seek(Number(li.dataset.t)));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        seek(Number(li.dataset.t));
      }
    });
  });

  setupResize(app);

  // 播放速度：記住上次選的速度；影片還沒開始播時 setPlaybackRate 可能被忽略，所以開始播放時再套一次
  const speedBtns = [...app.querySelectorAll('.guide-speed-btn')];
  let wantRate = Number(localStorage.getItem(SPEED_KEY)) || 1;
  if (!SPEEDS.includes(wantRate)) wantRate = 1;
  const markRate = (r) => speedBtns.forEach((b) => {
    const on = Number(b.dataset.rate) === r;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const applyRate = () => {
    if (player?.setPlaybackRate && player.getPlaybackRate?.() !== wantRate) player.setPlaybackRate(wantRate);
  };
  markRate(wantRate);
  speedBtns.forEach((b) => b.addEventListener('click', () => {
    wantRate = Number(b.dataset.rate);
    localStorage.setItem(SPEED_KEY, String(wantRate));
    markRate(wantRate);
    applyRate();
  }));

  const YT = await loadYouTubeApi();
  if (!isCurrent()) return;
  player = new YT.Player('yt-player', {
    videoId,
    playerVars: { rel: 0, playsinline: 1, cc_load_policy: 0 },
    events: {
      onReady: applyRate,
      onStateChange: (e) => { if (e.data === YT.PlayerState.PLAYING) applyRate(); },
      // 使用者從播放器齒輪改速度時，按鈕也跟著亮
      onPlaybackRateChange: (e) => {
        wantRate = e.data;
        if (SPEEDS.includes(e.data)) localStorage.setItem(SPEED_KEY, String(e.data));
        markRate(e.data);
      },
    },
  });
  const timer = setInterval(() => {
    if (!isCurrent() || !document.body.contains(now)) return stopCurrent();
    if (player?.getCurrentTime) update(player.getCurrentTime());
  }, POLL_MS);
  stopCurrent = () => {
    clearInterval(timer);
    stopCurrent = () => {};
  };
}

// 影片寬度＝版面最大寬度扣掉左右留白、欄距和右側列表。版面置中，所以把手位置 x 對應的影片寬度是
// 2 × (x − 左留白) − 視窗寬 + 其餘寬度；超過視窗能放的寬度就停在滿版。
function setupResize(app) {
  const handle = app.querySelector('.guide-resize');
  const side = app.querySelector('.guide-side');
  const layout = app.querySelector('.guide-layout');
  if (!handle || !side || !layout) return;
  const metrics = () => {
    const cs = getComputedStyle(app);
    const padL = parseFloat(cs.paddingLeft);
    const extra = padL + parseFloat(cs.paddingRight) + parseFloat(getComputedStyle(layout).columnGap) + side.offsetWidth;
    const vw = document.documentElement.clientWidth;
    return { padL, extra, vw, max: Math.max(MIN_WIDTH, vw - extra) };
  };
  let width = Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH;
  const apply = (w, save) => {
    width = Math.max(MIN_WIDTH, Math.round(w));
    app.style.setProperty('--guide-max', `${width + metrics().extra}px`);
    handle.setAttribute('aria-valuenow', String(width));
    if (save) localStorage.setItem(WIDTH_KEY, String(width));
  };
  apply(width, false);

  let dragging = false;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    app.classList.add('guide-resizing');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const m = metrics();
    apply(Math.min(m.max, 2 * (e.clientX - m.padL) - m.vw + m.extra), false);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    app.classList.remove('guide-resizing');
    apply(Math.min(width, metrics().max), true);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', () => apply(DEFAULT_WIDTH, true));
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 160 : 40;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const cur = Math.min(width, metrics().max);
      apply(Math.min(metrics().max, cur + (e.key === 'ArrowRight' ? step : -step)), true);
    }
  });
}
