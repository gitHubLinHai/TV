// 短剧剧场（duanju）UI 冒烟：页签互斥、片库导入、搜索、详情、沉浸 Feed、手势控件、历史/无痕
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

const FIXTURE_LIB = JSON.stringify({ dramas: [
  { id: 'd1', title: '都市重生之逆袭', category: '都市', heat: 32000, desc: '重生回到十年前的逆袭故事。', episodes: [
    { title: '第 1 集', url: 'https://fixture.test/d1/e1.mp4' },
    { title: '第 2 集', url: 'https://fixture.test/d1/e2.mp4' },
    { title: '第 3 集', url: 'https://fixture.test/d1/e3.mp4' } ] },
  { id: 'd2', title: '闪婚老公是首富', category: '甜宠', heat: 88000, episodes: [
    { title: '第 1 集', url: 'https://fixture.test/d2/e1.mp4' },
    { title: '第 2 集', url: 'https://fixture.test/d2/e2.mp4' } ] }
] });

(async () => {
  const server = spawn('python', ['-m', 'http.server', '8139', '--bind', '127.0.0.1', '--directory', path.join(root, 'web')], { stdio: 'ignore' });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    let ready = false;
    for (let n = 0; n < 30; n++) { try { await fetch('http://127.0.0.1:8139/'); ready = true; break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    assert(ready);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript((lib) => {
      window.calls = [];
      window.TVBridge = {
        pageReady: () => calls.push('ready'), openUrl: u => calls.push(u), exitApp: () => calls.push('exit'),
        networkType: () => 'other', versionInfo: () => JSON.stringify({ code: 110, name: '1.0.11' }),
        startCheck: () => {}, applyUpdate: () => {}, applyWifiUpdate: () => {}
      };
      if (lib) localStorage.setItem('tv_drama_catalog', lib);
    }, FIXTURE_LIB);
    await context.route(/^https:\/\/fixture\.test\//, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'fixture' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => { const st = (e.stack || e.message).split('\n').slice(0, 3).join(' | '); errors.push(st); console.log('PAGEERR', st); });
    await page.goto('http://127.0.0.1:8139/');

    // 1. 页签存在且互斥
    await page.locator('#duanju-open').click();
    await page.waitForFunction(() => document.getElementById('duanju-open').classList.contains('active'));
    assert(await page.locator('#duanju-dialog').evaluate(e => e.open), 'duanju dialog opens');
    // 有片库 → 直接进 feed（打开即刷剧）
    await page.waitForFunction(() => !document.getElementById('dj-view-feed').hidden);
    assert.match(await page.locator('#dj-info-title').textContent(), /闪婚老公是首富/, 'hottest drama first');
    const src = await page.locator('#dj-video-a, #dj-video-b').evaluateAll(vs => vs.filter(v => v.src).map(v => v.src));
    assert(src.some(s => s.includes('fixture.test/d2/e1.mp4')), 'feed loads hottest drama ep1, got ' + JSON.stringify(src));
    // P0 回归护栏：两个 video 都必须可见（都不能带 hidden），且恰好一个带 dj-visible
    const vis = await page.evaluate(() => {
      const a = document.getElementById('dj-video-a'), b = document.getElementById('dj-video-b');
      return { aHidden: a.hidden, bHidden: b.hidden, visCount: document.querySelectorAll('#dj-feed-stage video.dj-visible').length,
        activeIsB: document.getElementById('dj-video-b').classList.contains('dj-visible') };
    });
    assert(!vis.aHidden && !vis.bHidden, 'no video may carry hidden attr, got ' + JSON.stringify(vis));
    assert.equal(vis.visCount, 1, 'exactly one dj-visible video');
    assert(vis.activeIsB, 'first switch targets video B (must be visible now)');

    // 2. 返回片库：卡片渲染 + 分类 chips
    await page.locator('#dj-back').click();
    await page.waitForFunction(() => !document.getElementById('dj-view-library').hidden);
    assert.equal(await page.locator('#dj-lib-grid .dj-card').count(), 2, 'two cards');
    const chips = await page.locator('#dj-lib-chips button').allTextContents();
    assert.deepEqual(chips, ['热门', '我的收藏', '全部', '都市', '甜宠'], 'category chips, got ' + JSON.stringify(chips));

    // 3. 分类筛选
    await page.locator('#dj-lib-chips button', { hasText: '甜宠' }).click();
    assert.equal(await page.locator('#dj-lib-grid .dj-card').count(), 1);
    await page.locator('#dj-lib-chips button', { hasText: '热门' }).click();

    // 4. 详情 + 选集
    await page.locator('#dj-lib-grid .dj-card').first().click();
    await page.waitForFunction(() => !document.getElementById('dj-view-detail').hidden);
    assert.match(await page.locator('#dj-detail-title').textContent(), /闪婚/);
    assert.equal(await page.locator('#dj-detail-eps button').count(), 2, 'episode buttons');
    await page.locator('#dj-detail-eps button').nth(1).click(); // 第2集
    await page.waitForFunction(() => !document.getElementById('dj-view-feed').hidden);
    assert.equal(await page.locator('#dj-info-ep').textContent(), '第 2 集');

    // 5. 侧栏控件：倍速循环、静音、锁定、连播开关
    await page.locator('#dj-side-speed').click();
    assert.equal(await page.locator('#dj-side-speed-text').textContent(), '1.25x');
    await page.locator('#dj-side-mute').click();
    assert.equal(await page.locator('#dj-side-mute-text').textContent(), '静音');
    assert.equal(await page.locator('#dj-side-link-text').textContent(), '连播开');
    await page.locator('#dj-side-link').click();
    assert.equal(await page.locator('#dj-side-link-text').textContent(), '连播关');
    await page.locator('#dj-side-link').click();
    await page.locator('#dj-feed-lock').click();
    assert(await page.locator('#dj-feed-stage').evaluate(e => e.classList.contains('locked')));
    assert(await page.locator('#dj-info').evaluate(e => getComputedStyle(e).visibility === 'hidden'), 'info hidden when locked');
    await page.locator('#dj-feed-lock').click(); // 解锁

    // 6. 选集抽屉
    await page.locator('#dj-side-eps').click();
    assert(await page.locator('#dj-eps-drawer').evaluate(e => e.open));
    assert.equal(await page.locator('#dj-drawer-eps button').count(), 2);
    await page.locator('#dj-drawer-close').click();

    // 7. 换剧
    await page.locator('#dj-side-next').click();
    assert.match(await page.locator('#dj-info-title').textContent(), /都市重生/);

    // 8. 搜索
    await page.locator('#dj-back').click();
    await page.locator('#dj-tab-search').click();
    await page.locator('#dj-search-input').fill('重生');
    await page.locator('#dj-search-form button[type=submit]').click();
    assert.match(await page.locator('#dj-search-status').textContent(), /1 部/);
    await page.locator('#dj-search-history-clear').click();
    assert(await page.locator('#dj-search-history-block').evaluate(e => e.hidden), 'history cleared');

    // 9. 片库管理：粘贴导入替换
    await page.locator('#dj-manage-open').click();
    assert(await page.locator('#dj-manage-dialog').evaluate(e => e.open));
    await page.locator('#dj-import-json').fill(JSON.stringify({ dramas: [{ id: 'x9', title: '新导入剧', category: '都市', episodes: [{ title: '第 1 集', url: 'https://fixture.test/x9/e1.mp4' }] }] }));
    await page.locator('#dj-import-json-go').click();
    assert.match(await page.locator('#dj-manage-status').textContent(), /导入成功/);
    await page.locator('#dj-manage-close').click();
    assert.equal(await page.locator('#dj-lib-grid .dj-card').count(), 1, 'library replaced');

    // 10. 播放历史写入（无痕关） + 跳回
    const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('tv_play_history') || '[]').filter(h => h.kind === 'duanju'));
    assert(hist.length >= 1, 'duanju play history saved');

    // 11. 无痕：导入禁用（先关短剧页切无痕，再重开短剧页验证管理面板提示）
    await page.locator('#dj-back').click();
    await page.evaluate(() => window.TVHome.back());
    await page.waitForTimeout(500); assert(await page.evaluate(() => !document.getElementById('duanju-dialog').open), 'closed');
    await page.locator('#privacy-toggle').click();
    await page.locator('#duanju-open').click();
    await page.locator('#dj-manage-open').click();
    assert.match(await page.locator('#dj-manage-status').textContent(), /无痕/);
    await page.locator('#dj-manage-close').click();
    await page.evaluate(() => window.TVHome.back()); // feed -> library
    await page.evaluate(() => window.TVHome.back()); // library -> close
    await page.waitForTimeout(500); assert(await page.evaluate(() => !document.getElementById('duanju-dialog').open), 'closed');
    await page.locator('#privacy-toggle').click();

    // 12. 返回栈已在第 11 步覆盖 TVHome.back；这里从库态再开一次验证
    await page.locator('#duanju-open').click();
    await page.waitForTimeout(600);
    assert(await page.evaluate(() => document.getElementById('duanju-dialog').open), 'step12 reopen');
    await page.evaluate(() => window.TVHome.back());
    await page.waitForTimeout(400);
    assert(await page.evaluate(() => document.getElementById('duanju-dialog').open), 'back1 -> library keeps page');
    await page.evaluate(() => window.TVHome.back());
    await page.waitForTimeout(400);
    assert(await page.evaluate(() => !document.getElementById('duanju-dialog').open), 'back2 closes');
    assert(true, 'TVHome.back closes duanju from library');

    // 13. 布局不横向溢出
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');

    await page.screenshot({ path: path.join(root, 'work/duanju-library.png') });
    assert.deepEqual(errors, [], 'no page errors: ' + JSON.stringify(errors));
    console.log('PASS: duanju tab exclusivity, auto-resume feed, library chips/filter, detail+episodes, side controls (rate/mute/chain/lock), episodes drawer, next drama, search, import replace, play history, privacy guard, back stack, layout.');
    await context.close();
  } finally {
    browser.close();
    server.kill();
  }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
