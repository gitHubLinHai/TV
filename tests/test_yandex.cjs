const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
// Yandex 搜索栏：新壳走 openYandexSearch；旧壳（无该方法）回退 openUrl；复制网址；历史；无痕；XSS；网页预览同页跳转。
(async () => {
  const server = spawn('python', ['-m','http.server','8139','--bind','127.0.0.1','--directory',path.join(root,'web')],{stdio:'ignore'});
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const yandex = q => 'https://yandex.com/search/?text=' + encodeURIComponent(q);
  try {
    let ready=false; for(let n=0;n<30;n++){try{await fetch('http://127.0.0.1:8139/');ready=true;break;}catch{await new Promise(r=>setTimeout(r,100));}}
    assert(ready);
    async function run(nativeShell){
      const context=await browser.newContext({viewport:{width:390,height:844}});
      await context.addInitScript(nativeShell=>{
        window.calls=[]; window.copied=[]; window.TVBridge={
          netdiskRequest:(id,body)=>{const r=JSON.parse(body);const data=r.action==='token'?{code:0,data:{stoken:'fixture'}}:r.action==='files'?{code:0,data:{list:[{fid:'folder',file_name:'目录',dir:true}]}}:{code:0,data:{merged_by_type:{quark:[{url:'https://pan.quark.cn/s/test123',note:'测试用分享',source:'fixture'}]}}};queueMicrotask(()=>window.__netdiskReply(id,{ok:true,data}));},
          pageReady:()=>calls.push('ready'),openUrl:url=>calls.push(url),openDownloads:()=>{},reloadHome:()=>{},exitApp:()=>{},
          networkType:()=> 'other',versionInfo:()=>JSON.stringify({code:168,name:'1.0.68'}),startCheck:()=>{},applyUpdate:()=>{},applyWifiUpdate:()=>{}
        };
        if(nativeShell)window.TVBridge.openYandexSearch=q=>calls.push('yandex:'+q);
        Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>{window.copied.push(t);return Promise.resolve();}},configurable:true});
      },nativeShell);
      const page=await context.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto('http://127.0.0.1:8139/');
      return {context,page,errors};
    }
    let {context,page,errors}=await run(true);
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+width);
    }
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(root,'work/yandex-bar.png'),fullPage:false});
    await page.locator('#yandex-query').fill('unity 热更 教程 + 中文');
    await page.locator('#yandex-form button[type=submit]').click();
    assert.equal(await page.evaluate(()=>calls.at(-1)),'yandex:unity 热更 教程 + 中文','native shell must use openYandexSearch(query)');
    assert.equal(await page.evaluate(()=>calls.filter(x=>/^https?:/.test(String(x))).length),0,'native shell must not open the raw URL itself');
    await page.locator('#yandex-copy').click();
    assert.deepEqual(await page.evaluate(()=>copied),[yandex('unity 热更 教程 + 中文')],'copy button copies the Yandex search URL');
    assert.match(await page.locator('#toast').textContent(),/已复制网址/);
    assert.equal(await page.locator('#yandex-history button').count(),1);
    assert.match(await page.locator('#yandex-hint').textContent(),/长按/);
    await page.reload();assert.equal(await page.locator('#yandex-history button').count(),1,'yandex history persists');
    await page.locator('#yandex-history button').first().click();
    assert.equal(await page.evaluate(()=>calls.at(-1)),'yandex:unity 热更 教程 + 中文','history chip re-runs the search');
    await page.locator('#yandex-history-clear').click();
    assert.equal(await page.locator('#yandex-history button').count(),0);assert(await page.locator('#yandex-history').isHidden());assert(await page.locator('#yandex-history-clear').isHidden());
    await page.locator('#yandex-query').fill('   ');await page.locator('#yandex-form button[type=submit]').click();
    assert.equal(await page.evaluate(()=>calls.filter(x=>String(x).startsWith('yandex:')).length),1,'blank input must not search (calls reset on reload; only the chip click so far)');
    await page.locator('#yandex-query').fill('<img src=x onerror=alert(1)>');await page.locator('#yandex-form button[type=submit]').click();
    assert.equal(await page.locator('#yandex-history img').count(),0,'history renders as text');
    // 无痕：隐藏复制与历史，不写入记录，但仍可搜索
    await page.locator('#privacy-toggle').click();
    assert(await page.locator('#yandex-copy').isHidden());assert(await page.locator('#yandex-history').isHidden());
    assert.equal(await page.locator('#yandex-query').inputValue(),'','privacy toggle clears the yandex input');
    const before=await page.evaluate(()=>JSON.parse(localStorage.getItem('tv_yandex_history')||'[]').length);
    await page.locator('#yandex-query').fill('secret');await page.locator('#yandex-form button[type=submit]').click();
    assert.equal(await page.evaluate(()=>calls.at(-1)),'yandex:secret');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('tv_yandex_history')||'[]').length),before,'privacy must not record');
    assert.deepEqual(errors,[]);await context.close();
    // 旧壳：无 openYandexSearch → 回退 openUrl(yandex 网址)，提示走菜单复制
    ({context,page,errors}=await run(false));
    await page.locator('#yandex-query').fill('旧壳 测试');await page.locator('#yandex-form button[type=submit]').click();
    assert.equal(await page.evaluate(()=>calls.at(-1)),yandex('旧壳 测试'),'old shell falls back to openUrl');
    assert.match(await page.locator('#yandex-hint').textContent(),/复制链接/);
    await page.locator('#yandex-copy').click();
    assert.deepEqual(await page.evaluate(()=>copied),[yandex('旧壳 测试')]);
    assert.deepEqual(errors,[]);await context.close();
    // 真实网页预览（无桥接）：当前页跳转 yandex.com
    const real=await browser.newContext({viewport:{width:390,height:844}});
    await real.route(/^https:\/\/yandex\.com\//,route=>route.fulfill({contentType:'text/html',body:'<html><body>Yandex fixture</body></html>'}));
    const actual=await real.newPage();await actual.goto('http://127.0.0.1:8139/');
    await actual.locator('#yandex-query').fill('preview + 中文');
    await Promise.all([actual.waitForURL('https://yandex.com/search/**'),actual.locator('#yandex-form button[type=submit]').click()]);
    assert.equal(new URL(actual.url()).searchParams.get('text'),'preview + 中文');
    assert.equal(real.pages().length,1,'preview must navigate the same tab');
    await real.close();
    console.log('PASS: Yandex bar — native shell openYandexSearch, old-shell openUrl fallback, copy search URL, history chips, privacy, XSS text, preview same-tab navigation, 4 viewports.');
  } finally {await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
