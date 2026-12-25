package main

import (
	"log"
	"runtime/debug"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// 宿主「释放内存」「关闭界面释放 WebView」与「离屏休眠」共用同一套释放流程：
//  1. 页面内广播 release_memory，让前端卸载已渲染的邮件正文、裁剪会话快照（不重新加载界面）；
//  2. 需要释放整页时，用原生 SetURL 跳到 about:blank，让旧文档被替换；
//  3. 交回调用方处理收尾（隐藏窗口复用、放行关闭或触发一次 Go 堆回收）。
//
// 只释放渲染层，不做任何数据删除：邮件正文仍在数据库与后端缓存里，重新进入会话即按需重建。

// releaseMemoryJS 在页面内广播宿主「释放内存」事件（与菜单/桥接走的同一事件通道）。
const releaseMemoryJS = `(function(){try{window.dispatchEvent(new CustomEvent("maillite:host-navigate",{detail:{release_memory:true}}));return true}catch(e){return false}})()`

// stripDocumentJS 在关闭/休眠前清空页面 DOM。
// WKWebView 把页面导航到空白页时，旧页面可能留在页面缓存里继续持有整棵 DOM；
// 先显式移除节点，解析文档与排版对象才会真正变成可回收。
const stripDocumentJS = `(function(){try{var b=document.body;if(b){b.replaceChildren();}var h=document.head;if(h){h.replaceChildren();}return true}catch(e){return false}})()`

const (
	releaseMemoryStageDelay = 180 * time.Millisecond
	releaseMemoryBlankDelay = 400 * time.Millisecond
	releaseMemoryFreeDelay  = 400 * time.Millisecond
)

// execJSInWindow 向指定窗口注入脚本，测试中可替换为记录器。
func (c *DesktopController) execJSInWindow(win *application.WebviewWindow, js string) {
	if win == nil || js == "" {
		return
	}
	c.mu.RLock()
	fn := c.execJSFn
	c.mu.RUnlock()
	if fn != nil {
		fn(win, js)
		return
	}
	win.ExecJS(js)
}

// blankWindowURL 原生跳转目标。用 SetURL 而不是 loadHTMLString：页面 URL 本身变成空白页后，
// 即使这个 WebView 日后被 WebKit 重载，也只会加载一个空白页（实测约 14 MB），不会把应用重新拉起来。
const blankWindowURL = "about:blank"

// blankWindowPage 把窗口原生导航到 about:blank，让旧页面被替换。
func (c *DesktopController) blankWindowPage(win *application.WebviewWindow) {
	if win == nil {
		return
	}
	c.mu.RLock()
	fn := c.setURLFn
	c.mu.RUnlock()
	if fn != nil {
		fn(win, blankWindowURL)
		return
	}
	win.SetURL(blankWindowURL)
}

func (c *DesktopController) releaseStageDelays() (stage, blank time.Duration) {
	c.mu.RLock()
	stageOverride := c.releaseStageDelayOverride
	blankOverride := c.releaseBlankDelayOverride
	c.mu.RUnlock()
	stage = releaseMemoryStageDelay
	if stageOverride > 0 {
		stage = stageOverride
	}
	blank = releaseMemoryBlankDelay
	if blankOverride > 0 {
		blank = blankOverride
	}
	return stage, blank
}

// beginWebviewRelease 分两阶段释放窗口内存：先让前端卸载正文，再把页面换成空白页，
// 最后回调 done（通常用于放行关闭或销毁窗口）。
func (c *DesktopController) beginWebviewRelease(win *application.WebviewWindow, reason string, done func()) {
	if win == nil {
		if done != nil {
			done()
		}
		return
	}
	c.execJSInWindow(win, releaseMemoryJS)
	stage, blank := c.releaseStageDelays()
	time.AfterFunc(stage, func() {
		c.execJSInWindow(win, stripDocumentJS)
		c.blankWindowPage(win)
		time.AfterFunc(blank, func() {
			if done != nil {
				done()
			}
		})
	})
	log.Printf("[desktop] 已请求页面释放已渲染正文与缓存（%s）", reason)
}

// releaseMainWindowMemoryNow 是「释放内存」菜单的实现：释放已渲染正文与前端缓存，
// 随后触发一次 Go 堆回收。不重新加载界面，当前会话、草稿与滚动位置保留。
func (c *DesktopController) releaseMainWindowMemoryNow() {
	c.mu.RLock()
	win := c.mainWin
	freeFn := c.freeOSMemoryFn
	c.mu.RUnlock()

	if win != nil {
		c.mu.RLock()
		emitFn := c.emitMemoryReleaseFn
		c.mu.RUnlock()
		if emitFn != nil {
			emitFn()
		} else {
			c.emitHostNavigate(map[string]any{"release_memory": true})
		}
	}
	log.Println("[desktop] 已请求前端释放已渲染正文与缓存，随后回收 Go 堆内存")
	delay := releaseMemoryFreeDelay
	c.mu.RLock()
	if c.releaseFreeDelayOverride > 0 {
		delay = c.releaseFreeDelayOverride
	}
	c.mu.RUnlock()
	time.AfterFunc(delay, func() {
		if freeFn != nil {
			freeFn()
			return
		}
		debug.FreeOSMemory()
	})
}

// unloadMainWindowToReuse 释放界面 WebView 的页面内存，但保留窗口壳供下次重开复用。
// 不能直接调用 Close()：Wails 的 Close 只关闭 NSWindow 而不销毁 WKWebView，窗口关掉后
// 整棵 DOM 仍留在常驻的 WebContent 进程里（实测关闭 100s 后仍有 40+ 文档），下次重开还会
// 再开一个新进程，反复开关只会越攒越多。改为卸载到空白页并隐藏窗口，重开时重新加载目标地址。
func (c *DesktopController) unloadMainWindowToReuse(win *application.WebviewWindow, reason string) {
	if win == nil {
		return
	}
	c.beginWebviewRelease(win, reason, func() {
		c.mu.Lock()
		c.closingAfterRelease = nil
		c.idleReleasingWin = nil
		if c.mainWin == win {
			c.mainWinBlank = true
		}
		c.mu.Unlock()
		win.Hide()
		c.onWindowVisibilityChanged(false)
		log.Printf("[desktop] 已卸载界面 WebView 页面并隐藏窗口（%s），重开时恢复原路由", reason)
	})
}
