package com.seagull.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.*;
import android.widget.*;

/** Google、网盘和视频网站共用的独立浏览页，绝不注册 JavascriptInterface。 */
public class BrowserActivity extends Activity {
    private WebView web;
    private LinearLayout layout;
    private FrameLayout full;
    private View video;
    private WebChromeClient.CustomViewCallback videoCallback;
    private EditText address;
    private ProgressBar progress;
    /** 由 Yandex 搜索栏进入：顶部地址栏兼作 Yandex 搜索框（显示关键词，回车即在 yandex.com 搜索）。 */
    private boolean yandexMode;
    private String lastQuery = "";
    private long lastTouchAt;
    private boolean debug;
    /** 仅 debuggable 构建输出，便于 adb logcat -s TVBrowser 诊断站点跳转。 */
    private void log(String message) { if (debug) android.util.Log.d("TVBrowser", message); }
    // 仅内存，用于返回首页后一键收藏；无痕浏览不更新此值。
    static volatile String lastUrl="", lastTitle="";
    private void bookmarkCurrent() {
        if(isPrivate())return;
        try { BookmarkStore.add(this,web.getUrl(),web.getTitle()); Toast.makeText(this,"已收藏当前页",Toast.LENGTH_SHORT).show(); }
        catch(Exception e){Toast.makeText(this,e.getMessage(),Toast.LENGTH_LONG).show();}
    }

    protected boolean isPrivate() { return false; }

    public static boolean isWebUrl(String value) {
        if (value == null) return false;
        Uri uri = Uri.parse(value);
        return ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                && uri.getHost() != null && uri.getUserInfo() == null;
    }

    /** Yandex 网页搜索网址（yandex.com，设备需能访问）；page 为 0 基页码（Yandex 的 p 参数）。 */
    public static String yandexSearchUrl(String query) { return yandexSearchUrl(query, 0); }
    public static String yandexSearchUrl(String query, int page) {
        return "https://yandex.com/search/?text=" + Uri.encode(query == null ? "" : query.trim()) + (page > 0 ? "&p=" + page : "");
    }

    /** 当前 Yandex 结果页的页码（p 参数，0 基）。 */
    private static int yandexPage(String url) {
        try { String p = Uri.parse(url == null ? "" : url).getQueryParameter("p"); return p == null ? 0 : Math.max(0, Integer.parseInt(p)); }
        catch (Exception e) { return 0; }
    }

    /** 当前页是 Yandex 搜索结果页时返回其中的关键词（供地址栏显示为搜索框内容），否则返回 null。 */
    private static String yandexQuery(String url) {
        if (url == null) return null;
        try {
            Uri uri = Uri.parse(url); String host = uri.getHost();
            String path = uri.getPath(); path = path == null ? "" : path.replaceAll("/+$", "");
            boolean search = path.equals("/search") || path.startsWith("/search/");
            if (host == null || !(host.equals("yandex.com") || host.endsWith(".yandex.com")) || !search) return null;
            String text = uri.getQueryParameter("text");
            return text == null || text.trim().isEmpty() ? null : text;
        } catch (Exception e) { return null; }
    }

    /** Yandex 翻页：直接构造结果页网址，不依赖页面内的翻页控件。 */
    private void yandexPageTurn(int delta) {
        String q = yandexQuery(web.getUrl()); if (q == null) q = lastQuery;
        if (q == null || q.trim().isEmpty()) { Toast.makeText(this, "先输入要搜索的关键词", Toast.LENGTH_SHORT).show(); return; }
        int page = yandexPage(web.getUrl()) + delta;
        if (page < 0) { Toast.makeText(this, "已是第一页", Toast.LENGTH_SHORT).show(); return; }
        web.loadUrl(yandexSearchUrl(q, page));
    }

    /** 注入 Yandex 结果页（ES5）：点结果链接/翻页链接时直接按 href 导航，不依赖站点脚本——部分机型的 WebView 上站点脚本会拦截点击却不跳转。 */
    private static final String YANDEX_TAP_FIX = "(function(){if(window.__tvTap)return;window.__tvTap=1;"
        + "document.addEventListener('click',function(e){var el=e.target;while(el&&el.tagName!=='A'&&el.tagName!=='a')el=el.parentNode;"
        + "if(!el||!el.href||!/^https?:\\/\\//i.test(el.href))return;"
        + "var m=el.href.match(/^https?:\\/\\/([^\\/]+)([^?#]*)/i),host=(m?m[1]:'').toLowerCase(),path=(m?m[2]:'').replace(/\\/+$/,'');"
        + "var yz=host==='yandex.com'||host.slice(-11)==='.yandex.com';"
        + "if(yz&&path!=='/search'&&path.indexOf('/search/')!==0&&path.indexOf('/clck/')!==0)return;"
        + "if(e.stopImmediatePropagation)e.stopImmediatePropagation();location.href=el.href;},true);})()";

    private void copyUrl(String url) {
        if (isPrivate()) return;
        ((android.content.ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(android.content.ClipData.newPlainText("网址", url));
        Toast.makeText(this, "已复制网址", Toast.LENGTH_SHORT).show();
    }
    /** 地址栏显示内容：Yandex 搜索模式下的结果页显示关键词（像搜索框），其余显示网址；复制按钮始终复制真实网址。 */
    private String shownAddress(String url) {
        if (yandexMode) {
            String q = yandexQuery(url);
            if (q != null) { lastQuery = q; return q; }
            // Yandex 站内其他页（验证码、图片等）仍显示关键词，地址栏保持“搜索框”语义；真实网址用“复制”获取。
            String host = url == null ? null : Uri.parse(url).getHost();
            if (host != null && (host.equals("yandex.com") || host.endsWith(".yandex.com")) && !lastQuery.isEmpty()) return lastQuery;
        }
        return url == null ? "" : url;
    }
    private void copyCurrent() {
        String url = web.getUrl();
        if (isWebUrl(url)) copyUrl(url); else Toast.makeText(this, "当前页面没有可复制的网址", Toast.LENGTH_SHORT).show();
    }
    /** 长按页面链接：一键复制该链接网址，或在当前页打开。无痕模式不提供复制。
     *  网址放在标题栏：部分 ROM（MIUI 系）的 AlertDialog 同时设置 message 与列表项时列表不显示。 */
    private void linkMenu(final String url) {
        new AlertDialog.Builder(this).setTitle(url)
            .setItems(new String[]{"复制网址", "打开"}, (d, which) -> { if (which == 0) copyUrl(url); if (which == 1) web.loadUrl(url); }).show();
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        if (isPrivate()) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & 2) != 0);
        debug = (getApplicationInfo().flags & 2) != 0;
        log("onCreate url=" + getIntent().getStringExtra("url") + " yandex=" + getIntent().getBooleanExtra("yandex", false) + " private=" + isPrivate());
        full = new FrameLayout(this);
        layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL);
        LinearLayout toolbar = new LinearLayout(this); toolbar.setPadding(dp(4), dp(4), dp(4), dp(4));
        button(toolbar, "‹", v -> onBackPressed());
        button(toolbar, "首页", v -> finish());
        address = new EditText(this); address.setSingleLine(true); address.setTextSize(13);
        address.setSaveEnabled(false);
        yandexMode = getIntent().getBooleanExtra("yandex", false);
        address.setHint(yandexMode ? "在 Yandex 搜索" : "网址或关键词");
        if (yandexMode) { String q0 = yandexQuery(getIntent().getStringExtra("url")); lastQuery = q0 == null ? "" : q0; }
        if (isPrivate()) address.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        if (isPrivate() && android.os.Build.VERSION.SDK_INT >= 26) address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        address.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        toolbar.addView(address, new LinearLayout.LayoutParams(0, dp(48), 1));
        address.setOnEditorActionListener((v, action, event) -> {
            String input = address.getText().toString().trim();
            String url = isWebUrl(input) ? input : (yandexMode ? yandexSearchUrl(input) : "https://quark.sm.cn/s?q=" + Uri.encode(input));
            if (yandexMode && !isWebUrl(input)) lastQuery = input;
            web.loadUrl(url);
            ((android.view.inputmethod.InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(address.getWindowToken(), 0);
            web.requestFocus(); return true;
        });
        if(!isPrivate())button(toolbar, "复制", v -> copyCurrent());
        if(!isPrivate())button(toolbar, "☆", v -> bookmarkCurrent());
        button(toolbar, "⋮", v -> menu());
        layout.addView(toolbar);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        layout.addView(progress, new LinearLayout.LayoutParams(-1, dp(2)));
        web = new WebView(this);
        web.setSaveEnabled(false);
        if (isPrivate() && android.os.Build.VERSION.SDK_INT >= 26) web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        web.setBackgroundColor(android.graphics.Color.rgb(16, 19, 24));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(true);
        String initialUrl = getIntent().getStringExtra("url");
        // 按 Chrome 移动版 UA 访问（去掉 WebView 标记 "; wv" 与 "Version/4.0"）：Yandex 等站点对 WebView UA 加强风控，易触发验证码。
        String defaultUa = settings.getUserAgentString();
        if (defaultUa != null) settings.setUserAgentString(defaultUa.replace("; wv", "").replace("Version/4.0 ", ""));
        if (isWebUrl(initialUrl) && "pan.quark.cn".equals(Uri.parse(initialUrl).getHost())) {
            settings.setUserAgentString(NetdiskHttp.UA);
            settings.setUseWideViewPort(true); settings.setLoadWithOverviewMode(true);
        }
        if (isPrivate()) { settings.setCacheMode(WebSettings.LOAD_NO_CACHE); settings.setSaveFormData(false); }
        settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(true);
        // 无手势的 window.open 也交给 onCreateWindow，由“最近触摸”放行：站点脚本常在异步计数后再开窗口，否则点结果无反应。
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        web.setOnTouchListener((v, ev) -> { if (ev.getActionMasked() == android.view.MotionEvent.ACTION_DOWN) lastTouchAt = android.os.SystemClock.uptimeMillis(); return false; });
        settings.setBuiltInZoomControls(true); settings.setDisplayZoomControls(false);
        if (android.os.Build.VERSION.SDK_INT >= 26) settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                log("pageStart " + url);
                address.setText(shownAddress(url));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                log("override " + url + " main=" + request.isForMainFrame() + " gesture=" + request.hasGesture() + " method=" + request.getMethod());
                if (isWebUrl(url)) return false;
                if (request.isForMainFrame() && request.hasGesture()) openOther(url);
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                address.setText(shownAddress(url)); if (!isPrivate()) CookieManager.getInstance().flush();
                if(!isPrivate() && isWebUrl(url)){lastUrl=url;lastTitle=view.getTitle();}
                // Yandex 结果页：点链接直接按 href 导航（不依赖站点脚本），翻页链接同样生效。纯页内点击处理，不暴露原生接口，无痕模式同样注入。
                if (yandexMode && url != null && url.contains("yandex.com/")) { log("inject tap fix @" + url); view.evaluateJavascript(YANDEX_TAP_FIX, null); }
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) Toast.makeText(BrowserActivity.this,
                    "页面连接失败，可刷新或切换网络。", Toast.LENGTH_LONG).show();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value); progress.setVisibility(value == 100 ? View.GONE : View.VISIBLE);
            }
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (video != null) { callback.onCustomViewHidden(); return; }
                video = view; videoCallback = callback; layout.setVisibility(View.GONE);
                full.addView(view, new FrameLayout.LayoutParams(-1, -1));
                getWindow().getDecorView().setSystemUiVisibility(5894);
            }
            @Override public void onHideCustomView() { leaveFullscreen(); }
            @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, android.os.Message message) {
                // 有用户手势，或 2.5 秒内有过触摸（站点异步 window.open）才放行；纯弹窗广告仍拦截。
                boolean recent = android.os.SystemClock.uptimeMillis() - lastTouchAt < 2500;
                log("newWindow gesture=" + gesture + " dialog=" + dialog + " recentTouch=" + recent);
                if (!gesture && !recent) return false;
                final WebView popup = new WebView(BrowserActivity.this);
                // 弹出的窗口视图需与主视图一致（启用 JS/DOM 存储），站点常先 window.open('') 再写入 location。
                popup.getSettings().setJavaScriptEnabled(true); popup.getSettings().setDomStorageEnabled(true);
                popup.setWebViewClient(new WebViewClient() {
                    @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest request) {
                        return request.isForMainFrame() && popupNav(request.getUrl().toString());
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView w, String url) { return popupNav(url); }
                    private boolean popupNav(String url) {
                        if ("about:blank".equals(url)) return false;
                        log("popupNav " + url);
                        if (isWebUrl(url)) web.loadUrl(url); else openOther(url);
                        popup.destroy(); return true;
                    }
                });
                ((WebView.WebViewTransport)message.obj).setWebView(popup); message.sendToTarget(); return true;
            }
        });
        // 长按链接：弹出“复制网址 / 打开”。返回 false 的长按（空白、文字）保持 WebView 默认行为（如文字选择）。
        web.setOnLongClickListener(v -> {
            if (isPrivate()) return false;
            WebView.HitTestResult hit = web.getHitTestResult();
            if (hit == null) return false;
            int type = hit.getType(); String link = hit.getExtra();
            log("longPress type=" + type + " extra=" + link);
            if ((type == WebView.HitTestResult.SRC_ANCHOR_TYPE || type == WebView.HitTestResult.UNKNOWN_TYPE) && isWebUrl(link)) { linkMenu(link); return true; }
            return false;
        });
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> {
            if (isPrivate()) { Toast.makeText(this,"无痕模式不创建下载记录；关闭无痕后再下载",Toast.LENGTH_LONG).show(); return; }
            if (!isWebUrl(url)) { Toast.makeText(this, "该下载不是普通 HTTP 文件链接，请使用网页提供的下载方式", Toast.LENGTH_LONG).show(); return; }
            String filename = URLUtil.guessFileName(url, disposition, mime).replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
            final String name = filename;
            new AlertDialog.Builder(this).setTitle("下载文件").setMessage(name + "\n使用系统下载管理器，可在下载列表查看。")
                .setPositiveButton("下载", (d, which) -> {
                    try {
                        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                        req.setTitle(name).setMimeType(mime).setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                        req.addRequestHeader("User-Agent", userAgent);
                        String cookie = CookieManager.getInstance().getCookie(url);
                        if (cookie != null) req.addRequestHeader("Cookie", cookie);
                        if (isWebUrl(web.getUrl())) req.addRequestHeader("Referer", web.getUrl());
                        req.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, System.currentTimeMillis() + "-" + name);
                        ((DownloadManager)getSystemService(DOWNLOAD_SERVICE)).enqueue(req);
                        Toast.makeText(this, "已加入下载列表", Toast.LENGTH_SHORT).show();
                    } catch (Exception e) { Toast.makeText(this, "无法创建下载任务", Toast.LENGTH_LONG).show(); }
                }).setNegativeButton("取消", null).show();
        });
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        full.addView(layout, new FrameLayout.LayoutParams(-1, -1)); setContentView(full);
        if (!isPrivate() && state != null) web.restoreState(state);
        if (web.getUrl() == null) {
            String url = getIntent().getStringExtra("url");
            web.loadUrl(isWebUrl(url) ? url : "https://quark.sm.cn/");
        }
    }
    private void button(LinearLayout bar, String text, View.OnClickListener listener) {
        Button b = new Button(this); b.setText(text); b.setMinWidth(0); b.setMinimumWidth(0);
        b.setPadding(dp(2), 0, dp(2), 0); bar.addView(b, new LinearLayout.LayoutParams(dp(48), dp(48))); b.setOnClickListener(listener);
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void openOther(String url) {
        if (isPrivate()) { Toast.makeText(this,"无痕模式不跳转外部应用",Toast.LENGTH_SHORT).show(); return; }
        Uri uri = Uri.parse(url); String scheme = uri.getScheme();
        if (scheme == null || scheme.matches("(?i)javascript|file|content|data|intent|about")) return;
        new AlertDialog.Builder(this).setMessage("打开对应应用？")
            .setPositiveButton("打开", (d, which) -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
                catch (Exception e) { Toast.makeText(this, "未安装对应应用", Toast.LENGTH_SHORT).show(); }
            }).setNegativeButton("取消", null).show();
    }
    private AlertDialog menu() {
        if (isPrivate()) return new AlertDialog.Builder(this).setTitle("无痕浏览 · 关闭后清理本次资料").setItems(new String[]{"刷新","前进","返回首页"},(d,w)->{ if(w==0)web.reload();if(w==1&&web.canGoForward())web.goForward();if(w==2)finish(); }).show();
        java.util.ArrayList<String> items = new java.util.ArrayList<>();
        if (yandexMode) { items.add("下一页"); items.add("上一页"); }
        for (String s : new String[]{"刷新", "前进", "复制链接", "系统浏览器打开", "下载列表", "返回首页", "收藏此网页", "网页视频控制", "清理网页缓存"}) items.add(s);
        final int base = yandexMode ? 2 : 0;
        return new AlertDialog.Builder(this).setItems(items.toArray(new String[0]), (d, which) -> {
            if (yandexMode) { if (which == 0) yandexPageTurn(1); if (which == 1) yandexPageTurn(-1); which -= base; if (which < 0) return; }
            if (which == 0) web.reload();
            if (which == 1 && web.canGoForward()) web.goForward();
            if (which == 2) copyCurrent();
            if (which == 3 && isWebUrl(web.getUrl())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(web.getUrl()))); }
                catch (Exception e) { Toast.makeText(this, "未安装浏览器", Toast.LENGTH_SHORT).show(); }
            }
            if (which == 4) {
                try { startActivity(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)); }
                catch (Exception e) { Toast.makeText(this, "没有下载列表应用", Toast.LENGTH_SHORT).show(); }
            }
            if (which == 5) finish();
            if (which == 6) {
                bookmarkCurrent();
            }
            if(which==7)videoMenu();
            if(which==8){web.clearCache(true);Toast.makeText(this,"已清理网页缓存，登录和书签保留",Toast.LENGTH_SHORT).show();}
        }).show();
    }
    private void videoMenu(){
        final String[] labels={"视频全屏","适应画面","裁剪铺满","拉伸铺满","0.75 倍速","1 倍速","1.5 倍速","2 倍速","锁定横屏","锁定竖屏","跟随系统"};
        new AlertDialog.Builder(this).setTitle("当前网页视频（需页面允许控制）").setItems(labels,(d,w)->{
            if(w>=8){setRequestedOrientation(new int[]{android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE,android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT,android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED}[w-8]);return;}
            String action=w==0?"if(v.requestFullscreen)v.requestFullscreen();else if(v.webkitEnterFullscreen)v.webkitEnterFullscreen();":w<=3?"v.style.objectFit='"+new String[]{"","contain","cover","fill"}[w]+"';v.style.width='100%';v.style.height='100%';":"v.playbackRate="+new float[]{.75f,1f,1.5f,2f}[w-4]+";";
            web.evaluateJavascript("(function(){var v=document.querySelector('video');if(!v)return false;try{"+action+"return true;}catch(e){return false;}})()",reply->{if(!"true".equals(reply))Toast.makeText(this,"当前页面未提供可控制的视频，跨域播放器需使用站点自带按钮",Toast.LENGTH_LONG).show();});
        }).show();
    }
    private void leaveFullscreen() {
        if (video == null) return;
        full.removeView(video); video = null; layout.setVisibility(View.VISIBLE);
        getWindow().getDecorView().setSystemUiVisibility(0);
        if (videoCallback != null) { videoCallback.onCustomViewHidden(); videoCallback = null; }
    }
    @Override public void onBackPressed() {
        if (video != null) leaveFullscreen(); else if (web.canGoBack()) web.goBack(); else finish();
    }
    @Override protected void onSaveInstanceState(Bundle state) { super.onSaveInstanceState(state); if (!isPrivate()) web.saveState(state); }
    @Override protected void onPause() { super.onPause(); web.onPause(); if (!isPrivate()) CookieManager.getInstance().flush(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onDestroy() { leaveFullscreen(); web.stopLoading(); if (isPrivate()) { web.clearHistory(); web.clearCache(true); web.clearFormData(); } web.destroy(); super.onDestroy(); }
}
