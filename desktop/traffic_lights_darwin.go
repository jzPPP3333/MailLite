//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc -mmacosx-version-min=11.0
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#include <math.h>

static const void *kMailLiteTrafficLightAdjusterKey = &kMailLiteTrafficLightAdjusterKey;

@interface MailLiteTrafficLightAdjuster : NSObject
@property (nonatomic, weak) NSWindow *window;
@property (nonatomic, weak) NSView *observedTitlebarView;
@property (nonatomic, assign) CGFloat leftInset;
@property (nonatomic, assign) CGFloat centerY;
@property (nonatomic, assign) BOOL adjusting;
- (instancetype)initWithWindow:(NSWindow *)window left:(CGFloat)left centerY:(CGFloat)centerY;
- (void)applyPosition;
@end

@implementation MailLiteTrafficLightAdjuster

- (instancetype)initWithWindow:(NSWindow *)window left:(CGFloat)left centerY:(CGFloat)centerY {
	self = [super init];
	if (self) {
		_window = window;
		_leftInset = left;
		_centerY = centerY;
		_adjusting = NO;

		NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
		NSArray<NSNotificationName> *winNotes = @[
			NSWindowDidResizeNotification,
			NSWindowDidEndLiveResizeNotification,
			NSWindowDidBecomeKeyNotification,
			NSWindowDidResignKeyNotification,
			NSWindowDidDeminiaturizeNotification,
			NSWindowDidExitFullScreenNotification
		];
		for (NSNotificationName name in winNotes) {
			[nc addObserver:self selector:@selector(handleWindowNotification:) name:name object:window];
		}
		[self bindTitlebarObserverIfNeeded];
	}
	return self;
}

- (void)dealloc {
	[[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (void)bindTitlebarObserverIfNeeded {
	NSWindow *win = self.window;
	if (!win) {
		return;
	}
	NSButton *closeBtn = [win standardWindowButton:NSWindowCloseButton];
	NSView *tbView = [closeBtn superview];
	if (!tbView || tbView == self.observedTitlebarView) {
		return;
	}
	NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
	if (self.observedTitlebarView) {
		[nc removeObserver:self name:NSViewFrameDidChangeNotification object:self.observedTitlebarView];
	}
	self.observedTitlebarView = tbView;
	[tbView setPostsFrameChangedNotifications:YES];
	[nc addObserver:self selector:@selector(handleWindowNotification:) name:NSViewFrameDidChangeNotification object:tbView];
}

- (void)handleWindowNotification:(NSNotification *)note {
	(void)note;
	[self applyPosition];
}

- (void)applyPosition {
	if (self.adjusting) {
		return;
	}
	NSWindow *win = self.window;
	if (!win) {
		return;
	}
	// 全屏状态下系统自动将红黄绿按钮收入顶部自动隐藏菜单栏，不干预原生全屏行为
	if (([win styleMask] & NSWindowStyleMaskFullScreen) != 0) {
		return;
	}

	NSButton *closeBtn = [win standardWindowButton:NSWindowCloseButton];
	NSButton *miniBtn  = [win standardWindowButton:NSWindowMiniaturizeButton];
	NSButton *zoomBtn  = [win standardWindowButton:NSWindowZoomButton];
	if (!closeBtn || !miniBtn || !zoomBtn) {
		return;
	}

	NSView *titlebarView = [closeBtn superview];
	NSView *titlebarContainer = [titlebarView superview];
	NSView *themeFrame = [titlebarContainer superview];
	if (!titlebarView || !titlebarContainer || !themeFrame) {
		return;
	}

	self.adjusting = YES;
	[self bindTitlebarObserverIfNeeded];

	NSSize btnSize = [closeBtn frame].size;
	CGFloat targetTop = round(self.centerY - (btnSize.height * 0.5));
	if (targetTop < 6.0) {
		targetTop = 6.0;
	}

	// 扩展 NSTitlebarContainerView 高度以完整覆盖下移后的按钮点击与悬停 TrackingArea，确保三点集体悬停符号 100% 灵敏
	CGFloat requiredHeight = ceil(targetTop + btnSize.height + 8.0);
	if (requiredHeight < 28.0) {
		requiredHeight = 28.0;
	}

	BOOL changed = NO;

	NSRect themeBounds = [themeFrame bounds];
	CGFloat containerY = [themeFrame isFlipped] ? 0.0 : (themeBounds.size.height - requiredHeight);
	NSRect desiredContainerFrame = NSMakeRect(0.0, containerY, themeBounds.size.width, requiredHeight);
	if (!NSEqualRects([titlebarContainer frame], desiredContainerFrame)) {
		[titlebarContainer setFrame:desiredContainerFrame];
		changed = YES;
	}

	NSRect desiredTitlebarFrame = [titlebarContainer bounds];
	if (!NSEqualRects([titlebarView frame], desiredTitlebarFrame)) {
		[titlebarView setFrame:desiredTitlebarFrame];
		changed = YES;
	}

	CGFloat btnY = [titlebarView isFlipped]
		? targetTop
		: (desiredTitlebarFrame.size.height - targetTop - btnSize.height);

	const CGFloat buttonStep = 20.0;
	NSArray<NSButton *> *buttons = @[closeBtn, miniBtn, zoomBtn];
	for (NSUInteger i = 0; i < [buttons count]; i++) {
		NSButton *btn = buttons[i];
		NSRect cur = [btn frame];
		NSPoint nextOrigin = NSMakePoint(self.leftInset + (buttonStep * (CGFloat)i), btnY);
		if (!NSEqualPoints(cur.origin, nextOrigin)) {
			[btn setFrameOrigin:nextOrigin];
			changed = YES;
		}
	}

	if (changed) {
		if ([titlebarView respondsToSelector:@selector(updateTrackingAreas)]) {
			[titlebarView updateTrackingAreas];
		}
		[titlebarView setNeedsDisplay:YES];
	}

	self.adjusting = NO;
}

@end

static void mailliteSetTrafficLightPosition(void *nsWindowPtr, double left, double centerY) {
	if (!nsWindowPtr) {
		return;
	}
	uintptr_t rawWin = (uintptr_t)nsWindowPtr;
	void (^work)(void) = ^{
		NSWindow *win = (__bridge NSWindow *)((void *)rawWin);
		if (!win) {
			return;
		}
		MailLiteTrafficLightAdjuster *adj = objc_getAssociatedObject(win, kMailLiteTrafficLightAdjusterKey);
		if (!adj) {
			adj = [[MailLiteTrafficLightAdjuster alloc] initWithWindow:win left:(CGFloat)left centerY:(CGFloat)centerY];
			objc_setAssociatedObject(win, kMailLiteTrafficLightAdjusterKey, adj, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		} else {
			adj.leftInset = (CGFloat)left;
			adj.centerY = (CGFloat)centerY;
		}
		[adj applyPosition];
	};

	if ([NSThread isMainThread]) {
		work();
	} else {
		dispatch_async(dispatch_get_main_queue(), work);
	}
}
*/
import "C"

import (
	"github.com/wailsapp/wails/v3/pkg/application"
)

// resolveMacTrafficLightCoords 按当前激活的界面布局返回红黄绿交通灯的像素对齐坐标：
//   - "/tg"（TeleMail 贴边分栏视图）：顶栏从 y=0 起、高 54px (h-13.5)，中轴线 y=27pt，左起点 x=16pt；
//   - "/" + "tri-islands"（经典三岛工作台）：四周 10px 均匀衬底 + 岛顶栏高 56px (h-14)，中轴线 y=10+28=38pt，左起点 x=22pt；
//   - "/" + "floating-paper"（默认悬浮信纸贴边三栏）：四周 0px 贴边 + 顶栏高 56px (h-14)，中轴线 y=28pt，左起点 x=16pt。
func resolveMacTrafficLightCoords(route string, classicLayout string) (left float64, centerY float64) {
	if effectiveWindowRoute(route) == "/tg" {
		return 16.0, 27.0
	}
	if effectiveClassicLayout(classicLayout) == "tri-islands" {
		return 22.0, 38.0
	}
	return 16.0, 28.0
}

func syncMacTrafficLights(win *application.WebviewWindow, route string, classicLayout string) {
	if win == nil || application.Get() == nil {
		return
	}
	left, centerY := resolveMacTrafficLightCoords(route, classicLayout)
	application.InvokeAsync(func() {
		ptr := win.NativeWindow()
		if ptr == nil {
			return
		}
		C.mailliteSetTrafficLightPosition(ptr, C.double(left), C.double(centerY))
	})
}
