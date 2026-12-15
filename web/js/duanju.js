// 短剧剧场 —— 仿短视频沉浸式 Feed（上下滑切集）+ 片库/详情/搜索/选集
// 数据与“影视 → 本地片库”共用 localStorage tv_drama_catalog，扩展可选字段 poster/desc。
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.TVBridge;

  // ---------- 存储 ----------
  var K_CATALOG = 'tv_drama_catalog';   // 与旧本地片库互通
  var K_PROGRESS = 'tv_dj_progress';    // {dramaId:{ep,t,at}}
  var K_FAVS = 'tv_dj_favs';            // [id]
  var K_HISTORY = 'tv_dj_history';      // 搜索历史 [word]
  var K_PREFS = 'tv_dj_prefs';          // {muted,rate,chain}
  function readLS(k, fb) { try { return JSON.parse(localStorage.getItem(k)) || fb; } catch (e) { return fb; } }
  function writeLS(k, v) { if (privacy()) return; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  function privacy() { return window.TVPrivacy && window.TVPrivacy.enabled; }
  function toast(msg) {
    var t = $('dj-toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 2200);
  }

  // ---------- 片库 ----------
  var catalog = [];
  function validUrl(v) { var u = new URL(v); if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 8192) throw new Error('视频直链必须为 HTTPS 地址'); return u.href; }
  function parse(value) {
    var data = JSON.parse(value);
    if (!data || !Array.isArray(data.dramas) || data.dramas.length > 200) throw new Error('片库需要 dramas 数组，最多 200 部');
    var ids = Object.create(null);
    return data.dramas.map(function (d, index) {
      if (!d || typeof d.title !== 'string' || !d.title.trim() || !Array.isArray(d.episodes) || !d.episodes.length || d.episodes.length > 300) throw new Error('每部短剧需要名称和 1—300 集');
      var id = String(d.id || index); if (ids[id] || id.length > 100) throw new Error('短剧 ID 重复或过长'); ids[id] = true;
      return {
        id: id, title: d.title.trim().slice(0, 100),
        category: String(d.category || '其他').slice(0, 30),
        heat: Math.max(0, Number(d.heat) || 0),
        poster: (typeof d.poster === 'string' && /^https:\/\//.test(d.poster)) ? d.poster : '',
        desc: typeof d.desc === 'string' ? d.desc.slice(0, 300) : '',
        episodes: d.episodes.map(function (e, i) {
          if (!e || typeof e.url !== 'string') throw new Error('每集需要视频直链 url');
          return { title: String(e.title || '第 ' + (i + 1) + ' 集').slice(0, 100), url: validUrl(e.url) };
        })
      };
    });
  }
  function readCatalog() {
    catalog = [];
    try { catalog = parse(localStorage.getItem(K_CATALOG) || '{"dramas":[]}'); } catch (e) { catalog = []; toast('本地片库格式无效，请在管理里重新导入'); }
  }
  function sorted() { return catalog.slice().sort(function (a, b) { return b.heat - a.heat; }); }
  function byId(id) { for (var i = 0; i < catalog.length; i++) if (String(catalog[i].id) === String(id)) return catalog[i]; return null; }

  // ---------- 偏好 / 进度 / 收藏 ----------
  var prefs = readLS(K_PREFS, {}) || {};
  prefs.chain = prefs.chain !== false; prefs.muted = !!prefs.muted; prefs.rate = prefs.rate || 1;
  function savePrefs() { writeLS(K_PREFS, prefs); }
  var progress = readLS(K_PROGRESS, {}) || {};
  function saveProgress(dramaId, ep, t) {
    if (privacy() || !dramaId) return;
    progress[dramaId] = { ep: ep, t: Math.floor(t || 0), at: Date.now() };
    writeLS(K_PROGRESS, progress);
  }
  var favs = readLS(K_FAVS, []) || [];
  function isFav(id) { return favs.indexOf(String(id)) >= 0; }
  function toggleFav(id) {
    if (privacy()) { toast('无痕模式不保存收藏'); return false; }
    var s = String(id), i = favs.indexOf(s);
    if (i >= 0) favs.splice(i, 1); else favs.unshift(s);
    writeLS(K_FAVS, favs); return i < 0;
  }

  // ---------- 视图状态 ----------
  var mode = 'library';          // library | search | detail | feed
  var detailDrama = null;
  var feed = null;               // {drama, ep, active:'a'|'b', playing, muted, rate, timer}
  var locked = false;
  var RATE_STEPS = [1, 1.25, 1.5, 2, 0.75];

  function setMode(m) {
    mode = m;
    $('dj-view-library').hidden = m !== 'library';
    $('dj-view-search').hidden = m !== 'search';
    $('dj-view-detail').hidden = m !== 'detail';
    $('dj-view-feed').hidden = m !== 'feed';
    $('dj-tab-feed').classList.toggle('selected', m === 'feed');
    $('dj-tab-library').classList.toggle('selected', m === 'library' || m === 'detail');
    $('dj-tab-search').classList.toggle('selected', m === 'search');
    if (m !== 'feed') stopFeed();
  }
  function back() {
    if (mode === 'feed' || mode === 'search' || mode === 'detail') { setMode('library'); renderLibrary(); return true; }
    return false; // library：交给调用方关闭
  }

  // ---------- 片库视图 ----------
  var libCategory = '热门';
  function coverHtml(d) {
    if (d.poster) return '<img src="' + d.poster.replace(/"/g, '&quot;') + '" alt="" loading="lazy">';
    return '<b>' + d.title.slice(0, 1) + '</b>';
  }
  function dramaCard(d) {
    var c = document.createElement('button');
    c.type = 'button'; c.className = 'dj-card';
    c.innerHTML = '<span class="dj-cover">' + coverHtml(d) +
      (d.heat > 0 ? '<span class="dj-badge-heat"><svg><use href="#i-fire"/></svg>' + fmtHeat(d.heat) + '</span>' : '') +
      '<span class="dj-badge-ep">' + d.episodes.length + '集</span></span>' +
      '<span class="dj-card-body"><strong>' + esc(d.title) + '</strong><small>' + esc(d.category) + ' · ' + (d.desc ? esc(d.desc.slice(0, 14)) : '已导入') + '</small></span>';
    c.addEventListener('click', function () { openDetail(d); });
    return c;
  }
  function fmtHeat(h) { return h >= 10000 ? (h / 10000).toFixed(1).replace(/\.0$/, '') + 'w' : String(h); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function renderLibrary() {
    var cats = ['热门', '我的收藏', '全部'];
    catalog.forEach(function (d) { if (cats.indexOf(d.category) < 0) cats.push(d.category); });
    var chips = $('dj-lib-chips'); chips.textContent = '';
    cats.forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = c;
      if (c === libCategory) b.className = 'selected';
      b.addEventListener('click', function () { libCategory = c; renderLibrary(); });
      chips.appendChild(b);
    });
    var list;
    if (libCategory === '热门') { list = sorted(); }
    else if (libCategory === '我的收藏') { list = favs.map(byId).filter(Boolean); }
    else if (libCategory === '全部') { list = catalog.slice(); }
    else list = catalog.filter(function (d) { return d.category === libCategory; });
    var grid = $('dj-lib-grid'); grid.textContent = '';
    var frag = document.createDocumentFragment();
    list.forEach(function (d) { frag.appendChild(dramaCard(d)); });
    grid.appendChild(frag);
    var favEmpty = libCategory === '我的收藏' && catalog.length && !list.length;
    $('dj-lib-empty').hidden = catalog.length > 0 && !favEmpty;
    if (favEmpty) {
      $('dj-lib-empty').innerHTML = '<span class="dj-empty-icon"><svg><use href="#i-heart"/></svg></span><strong>还没有收藏</strong><p>在刷剧页双击屏幕或点右侧爱心收藏短剧，就会出现在这里。</p>';
    } else {
      $('dj-lib-empty').innerHTML = '<span class="dj-empty-icon"><svg><use href="#i-drama"/></svg></span><strong>片库还是空的</strong><p>点右上角“管理片库”导入你自己的片库 JSON（或粘贴导入）。导入后在这里看海报墙，在“刷剧”里上下滑动连播。</p><button id="dj-lib-manage" class="dj-cta">导入片库</button>';
      var btn = $('dj-lib-manage');
      if (btn) btn.addEventListener('click', openManage);
    }
  }

  // ---------- 详情 ----------
  function openDetail(d) {
    detailDrama = d;
    $('dj-detail-title').textContent = d.title;
    $('dj-detail-meta').textContent = d.category + ' · ' + d.episodes.length + ' 集' + (d.heat > 0 ? ' · 热度 ' + fmtHeat(d.heat) : '');
    $('dj-detail-desc').textContent = d.desc || '导入的本地片库暂无简介。';
    var poster = $('dj-detail-poster');
    poster.innerHTML = coverHtml(d);
    syncDetailFav();
    var p = progress[d.id];
    renderEps($('dj-detail-eps'), d, p ? p.ep : 0, function (i) { openFeed(d, i); });
    $('dj-detail-count').textContent = '已看到 ' + (p ? '第 ' + (p.ep + 1) + ' 集' : '尚未观看');
    setMode('detail');
  }
  function syncDetailFav() {
    var on = detailDrama && isFav(detailDrama.id);
    $('dj-detail-fav').classList.toggle('on', !!on);
    $('dj-detail-fav-text').textContent = on ? '已收藏' : '收藏';
  }
  function renderEps(box, drama, current, onpick) {
    box.textContent = '';
    var frag = document.createDocumentFragment();
    drama.episodes.forEach(function (e, i) {
      var b = document.createElement('button'); b.type = 'button';
      b.textContent = e.title;
      if (i === current) b.className = 'selected';
      else if (i < current) b.className = 'watched';
      b.addEventListener('click', function () { onpick(i); });
      frag.appendChild(b);
    });
    box.appendChild(frag);
  }

  // ---------- 搜索 ----------
  var searchWords = readLS(K_HISTORY, []) || [];
  function renderSearchHistory() {
    var block = $('dj-search-history-block');
    block.hidden = privacy() || !searchWords.length;
    var box = $('dj-search-history'); box.textContent = '';
    searchWords.slice(0, 12).forEach(function (w) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = w;
      b.addEventListener('click', function () { $('dj-search-input').value = w; doSearch(w); });
      box.appendChild(b);
    });
  }
  function rememberWord(w) {
    if (privacy()) return;
    searchWords = [w].concat(searchWords.filter(function (x) { return x !== w; })).slice(0, 12);
    writeLS(K_HISTORY, searchWords); renderSearchHistory();
  }
  function doSearch(w) {
    w = (w || '').trim();
    if (!w) return;
    rememberWord(w);
    var hits = catalog.filter(function (d) { return d.title.indexOf(w) >= 0 || d.category.indexOf(w) >= 0 || d.desc.indexOf(w) >= 0; });
    $('dj-search-result-wrap').hidden = false;
    $('dj-search-status').textContent = hits.length ? '找到 ' + hits.length + ' 部相关短剧' : '片库里没有匹配「' + w + '」的短剧';
    var grid = $('dj-search-grid'); grid.textContent = '';
    var frag = document.createDocumentFragment();
    hits.forEach(function (d) { frag.appendChild(dramaCard(d)); });
    grid.appendChild(frag);
  }

  // ================= 沉浸 Feed =================
  var va = $('dj-video-a'), vb = $('dj-video-b'), stage = $('dj-feed-stage');
  function activeV() { return feed && feed.active === 'a' ? va : vb; }
  function idleV() { return feed && feed.active === 'a' ? vb : va; }

  function openFeed(drama, ep, startAt) {
    if (feed && feed.timer) clearInterval(feed.timer); // 换剧/连播前先停旧进度计时，避免 interval 泄漏
    setMode('feed');
    feed = { drama: drama, ep: ep, active: 'a', timer: null, historyDone: false };
    locked = false; stage.classList.remove('locked');
    $('dj-feed-lock').classList.remove('active');
    $('dj-feed-lock-icon').setAttribute('href', '#i-unlock');
    applyPrefsToVideo();
    switchTo(ep, true, startAt || 0);
  }
  function stopFeed() {
    if (!feed) return;
    [va, vb].forEach(function (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { } });
    if (feed.timer) clearInterval(feed.timer);
    feed = null;
    $('dj-progress-fill').style.width = '0';
    $('dj-progress-thumb').style.left = '0';
  }
  function applyPrefsToVideo() {
    [va, vb].forEach(function (v) { v.muted = prefs.muted; v.playbackRate = prefs.rate; });
    $('dj-side-mute-icon').setAttribute('href', prefs.muted ? '#i-mute' : '#i-volume');
    $('dj-side-mute-text').textContent = prefs.muted ? '静音' : '有声';
    $('dj-side-speed-text').textContent = prefs.rate + 'x';
    $('dj-side-link-icon').setAttribute('href', '#i-repeat');
    $('dj-side-link').classList.toggle('on', prefs.chain);
    $('dj-side-link-text').textContent = prefs.chain ? '连播开' : '连播关';
  }

  // 切集：active 交替，idle 预载下一集；startAt>0 时元数据就绪后跳到续看位置
  function switchTo(ep, immediate, startAt) {
    if (!feed) return;
    var d = feed.drama;
    if (ep < 0 || ep >= d.episodes.length) return;
    feed.ep = ep;
    var cur = activeV(), nxt = idleV();
    var showNow = function () {
      cur.classList.add('dj-visible'); nxt.classList.remove('dj-visible');
      renderInfo(); markHistory();
    };
    feed.active = feed.active === 'a' ? 'b' : 'a';
    cur = activeV(); nxt = idleV();
    cur.src = d.episodes[ep].url;
    var seekTo = (startAt && startAt > 2) ? startAt : 0;
    if (seekTo && cur.readyState >= 1) { try { cur.currentTime = seekTo; } catch (e) { } seekTo = 0; }
    else if (seekTo) {
      var onMeta = function () { try { cur.currentTime = seekTo; } catch (e) { } cur.removeEventListener('loadedmetadata', onMeta); };
      cur.addEventListener('loadedmetadata', onMeta);
    }
    if (!immediate) { // 切集动画：旧画面滑出
      stage.animate && stage.animate(
        [{ transform: 'translateY(0)' }, { transform: 'translateY(-30px)', opacity: 0.6 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: 260, easing: 'ease-out' });
    }
    var p = play();
    if (p && p.catch) p.catch(function () { showCenter(true); });
    showNow();
    // 预载下一集
    var nx = ep + 1;
    if (nx < d.episodes.length) { nxt.src = d.episodes[nx].url; nxt.load(); }
    else { nxt.removeAttribute('src'); }
    startProgressTimer();
    saveProgress(d.id, ep, seekTo ? 0 : undefined);
  }

  function play() {
    var v = activeV();
    $('dj-feed-error').hidden = true; $('dj-feed-loading').hidden = false;
    return v.play().then(function () { $('dj-feed-loading').hidden = true; showCenter(false); }).catch(function (e) {
      $('dj-feed-loading').hidden = true;
      if (v.currentSrc && v.error) $('dj-feed-error').textContent = '这一集加载失败：片源可能失效，点右侧“换剧”或长按进度条跳集。';
      else if (e && e.name === 'NotAllowedError') $('dj-feed-error').textContent = '点击屏幕开始播放';
      $('dj-feed-error').hidden = false;
      showCenter(true);
    });
  }
  function togglePlay() {
    var v = activeV();
    if (v.paused) play(); else { v.pause(); saveProgress(feed.drama.id, feed.ep, v.currentTime); showCenter(true); }
  }
  function showCenter(pauseIcon) {
    var c = $('dj-feed-center');
    c.hidden = !pauseIcon && !activeV().paused;
    if (pauseIcon || activeV().paused) $('dj-feed-center-icon').setAttribute('href', pauseIcon && !activeV().paused ? '#i-play' : (activeV().paused ? '#i-play' : '#i-pause'));
    clearTimeout(showCenter._t);
    if (!pauseIcon && !activeV().paused) showCenter._t = setTimeout(function () { c.hidden = true; }, 800);
  }

  function renderInfo() {
    var d = feed.drama, e = d.episodes[feed.ep];
    $('dj-info-title').textContent = d.title;
    $('dj-info-ep').textContent = e.title.slice(0, 12);
    var chips = $('dj-info-chips'); chips.textContent = '';
    [d.category, d.episodes.length + ' 集全', '本地片库'].forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = c; chips.appendChild(b);
    });
    $('dj-info-desc').textContent = d.desc || '上下滑动切换集数 · 点右侧换一部剧';
    $('dj-side-fav').classList.toggle('on', isFav(d.id));
    $('dj-side-fav-n').textContent = isFav(d.id) ? '已收藏' : '收藏';
    $('dj-side-speed-text').textContent = prefs.rate + 'x';
  }
  function markHistory() {
    if (!feed || feed.historyDone) return;
    feed.historyDone = true;
    if (window.PlayHistory) window.PlayHistory.add({
      kind: 'duanju', title: feed.drama.title + ' · ' + feed.drama.episodes[feed.ep].title,
      duanju: { id: String(feed.drama.id), ep: feed.ep }
    });
  }
  function startProgressTimer() {
    if (feed.timer) clearInterval(feed.timer);
    feed.timer = setInterval(function () {
      var v = activeV();
      if (!feed || v.paused) return;
      updateBar(v);
      if (Math.floor(v.currentTime) % 3 === 0) saveProgress(feed.drama.id, feed.ep, v.currentTime);
    }, 300);
  }
  function updateBar(v) {
    if (!v.duration || !isFinite(v.duration)) return;
    var pct = Math.min(100, v.currentTime / v.duration * 100);
    $('dj-progress-fill').style.width = pct + '%';
    $('dj-progress-thumb').style.left = pct + '%';
  }

  function nextEp(auto) {
    if (!feed) return;
    if (feed.ep + 1 < feed.drama.episodes.length) { switchTo(feed.ep + 1); return; }
    // 最后一集
    saveProgress(feed.drama.id, feed.ep, 0);
    if (prefs.chain) {
      var order = sorted().filter(function (x) { return x.episodes.length; });
      var idx = -1;
      order.forEach(function (x, i) { if (x.id === feed.drama.id) idx = i; });
      if (order.length > 1) { var nd = order[(idx + 1) % order.length]; toast('本剧播完，已连播《' + nd.title + '》'); openFeed(nd, 0); return; }
    }
    if (auto) { toast('已是最后一集'); openEpsDrawer(); }
  }
  function prevEp() { if (feed && feed.ep > 0) switchTo(feed.ep - 1); }
  function nextDrama() {
    var order = sorted().filter(function (x) { return x.episodes.length; });
    if (!order.length) return;
    var idx = -1;
    if (feed) order.forEach(function (x, i) { if (x.id === feed.drama.id) idx = i; });
    var nd = order[(idx + 1) % order.length];
    openFeed(nd, 0);
    toast('《' + nd.title + '》');
  }

  // ---------- 手势：垂直切集 / 水平 seek / 单击暂停 / 双击收藏 ----------
  var touch = null; // {x0,y0,t0,mode:'v'|'h'|null, dragging}
  stage.addEventListener('touchstart', function (ev) {
    if (locked || ev.touches.length !== 1) return;
    touch = { x0: ev.touches[0].clientX, y0: ev.touches[0].clientY, t0: Date.now(), mode: null, y: ev.touches[0].clientY };
  }, { passive: true });
  stage.addEventListener('touchmove', function (ev) {
    if (!touch || locked) return;
    var dx = ev.touches[0].clientX - touch.x0, dy = ev.touches[0].clientY - touch.y0;
    if (!touch.mode) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) touch.mode = 'v';
      else if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) touch.mode = 'h';
    }
    if (touch.mode === 'v') {
      // 跟手位移 + 渐隐
      stage.style.transition = 'none';
      stage.style.transform = 'translateY(' + (dy * 0.55) + 'px)';
      stage.style.opacity = String(Math.max(0.4, 1 - Math.abs(dy) / 700));
    } else if (touch.mode === 'h') {
      seekPreview(dx);
    }
  }, { passive: true });
  stage.addEventListener('touchend', function (ev) {
    if (!touch) return;
    var dx = (ev.changedTouches[0].clientX - touch.x0), dy = (ev.changedTouches[0].clientY - touch.y0);
    var dt = Date.now() - touch.t0, m = touch.mode;
    var saved = touch; touch = null;
    if (locked) return;
    if (m === 'v') {
      stage.style.transition = 'transform .2s ease, opacity .2s ease';
      stage.style.transform = 'translateY(0)'; stage.style.opacity = '1';
      if (dy < -70) nextEp(false); else if (dy > 70) prevEp();
      return;
    }
    if (m === 'h') { commitSeek(dx); return; }
    if (dt < 260 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      // tap：双击收藏，单击暂停
      var now = Date.now();
      if (tapTime && now - tapTime < 320) {
        tapTime = 0; favPulse();
      } else {
        tapTime = now;
        setTimeout(function () { if (tapTime && Date.now() - tapTime >= 320) { tapTime = 0; togglePlay(); } }, 330);
      }
    }
  }, { passive: true });
  var tapTime = 0;
  // 桌面鼠标：单击暂停、双击收藏（pointerType=touch 的事件不处理，触摸走上面手势）
  var mdown = null;
  stage.addEventListener('pointerdown', function (ev) {
    if (ev.pointerType !== 'mouse' || locked || ev.button !== 0) return;
    mdown = { x: ev.clientX, y: ev.clientY, t: Date.now() };
  });
  stage.addEventListener('pointerup', function (ev) {
    if (!mdown || ev.pointerType !== 'mouse') return;
    var dx = ev.clientX - mdown.x, dy = ev.clientY - mdown.y, dt = Date.now() - mdown.t;
    mdown = null;
    if (locked || dt > 300 || Math.abs(dx) > 8 || Math.abs(dy) > 8) return;
    var now = Date.now();
    if (tapTime && now - tapTime < 320) { tapTime = 0; favPulse(); }
    else { tapTime = now; setTimeout(function () { if (tapTime && Date.now() - tapTime >= 320) { tapTime = 0; togglePlay(); } }, 330); }
  });
  function seekPreview(dx) {
    var v = activeV();
    if (!v.duration || !isFinite(v.duration)) return;
    var target = Math.max(0, Math.min(v.duration, seekBase(v) + dx / stage.clientWidth * v.duration));
    updateBarSeek(target, v.duration);
    var hint = $('dj-seek-hint');
    hint.hidden = false;
    $('dj-seek-time').textContent = fmtT(target) + ' / ' + fmtT(v.duration);
    $('dj-seek-label').textContent = (target > v.currentTime ? '快进 ' : '快退 ') + fmtT(Math.abs(target - v.currentTime));
  }
  var _seekFrom = 0;
  function seekBase(v) { return _seekFrom || v.currentTime; }
  function commitSeek(dx) {
    var v = activeV();
    $('dj-seek-hint').hidden = true;
    if (v.duration && isFinite(v.duration)) {
      var target = Math.max(0, Math.min(v.duration, seekBase(v) + dx / stage.clientWidth * v.duration));
      v.currentTime = target; saveProgress(feed.drama.id, feed.ep, target);
    }
    _seekFrom = 0;
  }
  function updateBarSeek(t, dur) {
    var pct = Math.min(100, t / dur * 100);
    $('dj-progress-fill').style.width = pct + '%';
    $('dj-progress-thumb').style.left = pct + '%';
  }
  function fmtT(s) { s = Math.max(0, Math.floor(s || 0)); var m = Math.floor(s / 60); return m + ':' + String(s % 60).padStart(2, '0'); }

  function favPulse() {
    if (!feed) return;
    toggleFav(feed.drama.id);
    renderInfo();
    toast(isFav(feed.drama.id) ? '已收藏《' + feed.drama.title + '》' : '已取消收藏');
    var c = $('dj-feed-center');
    $('dj-feed-center-icon').setAttribute('href', '#i-heart');
    c.hidden = false;
    setTimeout(function () { c.hidden = true; if (!activeV().paused) $('dj-feed-center-icon').setAttribute('href', '#i-pause'); }, 420);
  }

  // 进度条拖动（pointer events）
  var bar = $('dj-progress'), barDrag = false;
  function barSeek(clientX) {
    var v = activeV(), r = bar.getBoundingClientRect();
    if (!v.duration || !isFinite(v.duration)) return;
    var pct = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    updateBarSeek(pct * v.duration, v.duration);
  }
  bar.addEventListener('touchstart', function (ev) { barDrag = true; bar.classList.add('dragging'); barSeek(ev.touches[0].clientX); ev.stopPropagation(); }, { passive: true });
  bar.addEventListener('touchmove', function (ev) { if (barDrag) barSeek(ev.touches[0].clientX); ev.stopPropagation(); }, { passive: true });
  bar.addEventListener('touchend', function (ev) {
    if (!barDrag) return; barDrag = false; bar.classList.remove('dragging');
    var v = activeV(), r = bar.getBoundingClientRect();
    if (v.duration && isFinite(v.duration)) {
      var pct = Math.max(0, Math.min(1, (ev.changedTouches[0].clientX - r.left) / r.width));
      v.currentTime = pct * v.duration; saveProgress(feed.drama.id, feed.ep, v.currentTime);
    }
    ev.stopPropagation();
  }, { passive: true });
  // 桌面鼠标拖进度条（window 级，移出条外不丢）
  window.addEventListener('pointermove', function (ev) { if (barDrag && ev.pointerType === 'mouse') barSeek(ev.clientX); });
  window.addEventListener('pointerup', function (ev) {
    if (!barDrag || ev.pointerType !== 'mouse') return;
    barDrag = false; bar.classList.remove('dragging');
    var v = activeV(), r = bar.getBoundingClientRect();
    if (v.duration && isFinite(v.duration)) {
      var pct = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      v.currentTime = pct * v.duration; saveProgress(feed.drama.id, feed.ep, v.currentTime);
    }
  });

  // ---------- 事件绑定 ----------
  $('dj-back').addEventListener('click', function () {
    if (!back()) { $('duanju-dialog').close(); }
  });
  $('duanju-open').addEventListener('click', function () {
    if ($('duanju-dialog').open) return;
    ['vod-dialog', 'music-dialog', 'deal-dialog', 'drama-dialog'].forEach(function (id) { if ($(id).open) $(id).close(); });
    readCatalog(); renderLibrary(); renderSearchHistory(); applyPrefsToVideo();
    $('duanju-dialog').showModal();
    if (window.TVTabs) window.TVTabs.refresh();
    // 打开即刷剧（小鹿快看式）：有片库 → 续看/热门第一部；否则片库空态
    if (catalog.length) {
      var resume = resumeTarget();
      if (resume) openFeed(resume.d, resume.ep, resume.t);
      else { var first = sorted()[0]; openFeed(first, 0); }
    } else setMode('library');
  });
  function resumeTarget() {
    var best = null, at = 0;
    Object.keys(progress).forEach(function (id) {
      var p = progress[id], d = byId(id);
      if (!d || !d.episodes.length) return;
      var lastEp = p.ep >= d.episodes.length - 1 && p.t > 0;
      if (lastEp) return; // 已看完的不续
      if (p.at > at) { at = p.at; best = { d: d, ep: Math.min(p.ep, d.episodes.length - 1), t: p.t }; }
    });
    return best;
  }
  $('dj-tab-feed').addEventListener('click', function () {
    if (mode === 'feed') return;
    if (feed) { setMode('feed'); play(); return; }
    if (!catalog.length) { toast('先导入片库'); return; }
    var r = resumeTarget(); if (r) openFeed(r.d, r.ep, r.t); else openFeed(sorted()[0], 0);
  });
  $('dj-tab-library').addEventListener('click', function () { setMode('library'); renderLibrary(); });
  $('dj-tab-search').addEventListener('click', function () { setMode('search'); renderSearchHistory(); });
  $('dj-lib-manage').addEventListener('click', openManage);
  $('dj-manage-open').addEventListener('click', openManage);
  $('dj-search-form').addEventListener('submit', function (e) { e.preventDefault(); doSearch($('dj-search-input').value); });
  $('dj-search-history-clear').addEventListener('click', function () { searchWords = []; writeLS(K_HISTORY, searchWords); renderSearchHistory(); });
  $('dj-detail-fav').addEventListener('click', function () {
    if (!detailDrama) return;
    toggleFav(detailDrama.id); syncDetailFav(); renderInfo();
    toast(isFav(detailDrama.id) ? '已收藏' : '已取消收藏');
  });
  $('dj-detail-play').addEventListener('click', function () {
    if (!detailDrama) return;
    var p = progress[detailDrama.id];
    if (p) openFeed(detailDrama, Math.min(p.ep, detailDrama.episodes.length - 1), p.t);
    else openFeed(detailDrama, 0);
  });

  // feed 侧栏
  $('dj-side-fav').addEventListener('click', function () { if (feed) { toggleFav(feed.drama.id); renderInfo(); toast(isFav(feed.drama.id) ? '已收藏' : '已取消收藏'); } });
  $('dj-side-mute').addEventListener('click', function () { prefs.muted = !prefs.muted; savePrefs(); applyPrefsToVideo(); });
  $('dj-side-speed').addEventListener('click', function () {
    var i = RATE_STEPS.indexOf(prefs.rate); prefs.rate = RATE_STEPS[(i + 1) % RATE_STEPS.length];
    savePrefs(); applyPrefsToVideo(); toast('倍速 ' + prefs.rate + 'x');
  });
  $('dj-side-eps').addEventListener('click', openEpsDrawer);
  $('dj-side-next').addEventListener('click', nextDrama);
  $('dj-side-link').addEventListener('click', function () { prefs.chain = !prefs.chain; savePrefs(); applyPrefsToVideo(); toast(prefs.chain ? '连播开启：播完自动下一部' : '连播关闭'); });
  $('dj-feed-lock').addEventListener('click', function () {
    locked = !locked;
    stage.classList.toggle('locked', locked);
    $('dj-feed-lock').classList.toggle('active', locked);
    $('dj-feed-lock-icon').setAttribute('href', locked ? '#i-lock' : '#i-unlock');
    toast(locked ? '已锁定：仅解锁按钮可用' : '已解锁');
  });
  function openEpsDrawer() {
    if (!feed) return;
    $('dj-drawer-title').textContent = feed.drama.title + ' · 共 ' + feed.drama.episodes.length + ' 集';
    renderEps($('dj-drawer-eps'), feed.drama, feed.ep, function (i) { $('dj-eps-drawer').close(); switchTo(i); });
    $('dj-eps-drawer').showModal();
  }
  $('dj-drawer-close').addEventListener('click', function () { $('dj-eps-drawer').close(); });

  // video 状态
  [va, vb].forEach(function (v) {
    v.addEventListener('timeupdate', function () { if (v === activeV()) updateBar(v); });
    v.addEventListener('playing', function () { $('dj-feed-loading').hidden = true; $('dj-feed-error').hidden = true; });
    v.addEventListener('error', function () {
      if (v === activeV() && v.currentSrc) { $('dj-feed-error').textContent = '本集加载失败：片源可能失效，可“换剧”或选集跳过。'; $('dj-feed-error').hidden = false; $('dj-feed-loading').hidden = true; }
    });
    v.addEventListener('ended', function () { if (v === activeV()) nextEp(true); });
  });

  // ---------- 片库管理 ----------
  function openManage() {
    $('dj-import-json').value = '';
    var eps = catalog.reduce(function (n, d) { return n + d.episodes.length; }, 0);
    var blocked = privacy();
    $('dj-manage-status').textContent = blocked ? '无痕模式下不允许导入或清空片库。' : ('当前片库：' + catalog.length + ' 部 · ' + eps + ' 集');
    $('dj-import-json-go').disabled = blocked;
    $('dj-import-url-go').disabled = blocked;
    $('dj-manage-clear').disabled = blocked;
    $('dj-manage-dialog').showModal();
  }
  $('dj-manage-close').addEventListener('click', function () { $('dj-manage-dialog').close(); });
  $('dj-import-json-go').addEventListener('click', function () {
    if (privacy()) return;
    try {
      var list = parse($('dj-import-json').value);
      localStorage.setItem(K_CATALOG, JSON.stringify({ dramas: list }));
      catalog = list; libCategory = '热门';
      $('dj-manage-status').textContent = '导入成功：' + list.length + ' 部。';
      renderLibrary();
      toast('片库已导入：' + list.length + ' 部');
    } catch (e) { $('dj-manage-status').textContent = '导入失败：' + e.message; }
  });
  $('dj-import-url-go').addEventListener('click', function () {
    if (privacy()) return;
    var raw = $('dj-import-url').value.trim();
    var u;
    try { u = new URL(raw); } catch (e) { $('dj-manage-status').textContent = '请填写合法网址'; return; }
    if (u.protocol !== 'https:') { $('dj-manage-status').textContent = '仅支持 HTTPS 网址'; return; }
    $('dj-manage-status').textContent = '正在拉取片库…';
    fetch(raw, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }).then(function (text) {
      var list = parse(text);
      localStorage.setItem(K_CATALOG, JSON.stringify({ dramas: list }));
      catalog = list; libCategory = '热门'; renderLibrary();
      $('dj-manage-status').textContent = '导入成功：' + list.length + ' 部。';
      toast('片库已导入：' + list.length + ' 部');
    }).catch(function (e) {
      $('dj-manage-status').textContent = '拉取失败（' + (e.message || e) + '）。APK 内若受跨域限制，可把 JSON 内容复制后用下方粘贴导入。';
    });
  });
  $('dj-manage-clear').addEventListener('click', function () {
    if (privacy()) return;
    localStorage.removeItem(K_CATALOG); catalog = []; progress = {}; writeLS(K_PROGRESS, progress);
    $('dj-manage-status').textContent = '片库已清空。'; renderLibrary();
  });

  // 关闭清理
  $('duanju-dialog').addEventListener('close', function () {
    if (feed && feed.drama) { var v = activeV(); saveProgress(feed.drama.id, feed.ep, v.currentTime); }
    stopFeed(); detailDrama = null;
    if (window.TVTabs) window.TVTabs.refresh();
  });

  // ---------- 对外 ----------
  window.Duanju = {
    preload: function () { readCatalog(); },
    replay: function (id, ep) {
      // 播放历史跳回
      $('duanju-open').click();
      setTimeout(function () {
        var d = byId(id);
        if (!d) { toast('该剧已不在片库里'); return; }
        openFeed(d, Math.max(0, Math.min(ep || 0, d.episodes.length - 1)));
      }, 120);
    },
    back: back
  };
}());
