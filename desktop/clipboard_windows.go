//go:build windows && lite

package main

import (
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32DLL   = windows.NewLazySystemDLL("user32.dll")
	kernel32DLL = windows.NewLazySystemDLL("kernel32.dll")

	procOpenClipboard              = user32DLL.NewProc("OpenClipboard")
	procEmptyClipboard             = user32DLL.NewProc("EmptyClipboard")
	procCloseClipboard             = user32DLL.NewProc("CloseClipboard")
	procSetClipboardData           = user32DLL.NewProc("SetClipboardData")
	procRegisterClipboardFormatW   = user32DLL.NewProc("RegisterClipboardFormatW")
	procGetClipboardSequenceNumber = user32DLL.NewProc("GetClipboardSequenceNumber")
	procGlobalAlloc                = kernel32DLL.NewProc("GlobalAlloc")
	procGlobalLock                 = kernel32DLL.NewProc("GlobalLock")
	procGlobalUnlock               = kernel32DLL.NewProc("GlobalUnlock")
	procGlobalFree                 = kernel32DLL.NewProc("GlobalFree")
	procRtlMoveMemory              = kernel32DLL.NewProc("RtlMoveMemory")
)

const (
	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

type windowsConcealedClipboardBackend struct{}

func defaultConcealedClipboardBackend() concealedClipboardBackend {
	return windowsConcealedClipboardBackend{}
}

func globalAllocBytes(data []byte) uintptr {
	if len(data) == 0 {
		data = []byte{0}
	}
	h, _, _ := procGlobalAlloc.Call(gmemMoveable, uintptr(len(data)))
	if h == 0 {
		return 0
	}
	ptr, _, _ := procGlobalLock.Call(h)
	if ptr == 0 {
		procGlobalFree.Call(h)
		return 0
	}
	procRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)))
	procGlobalUnlock.Call(h)
	return h
}

func setClipboardBytes(format uintptr, data []byte) {
	if format == 0 {
		return
	}
	h := globalAllocBytes(data)
	if h == 0 {
		return
	}
	ret, _, _ := procSetClipboardData.Call(format, h)
	if ret == 0 {
		procGlobalFree.Call(h)
	}
}

func setClipboardDWORDZero(format uintptr) {
	var buf [4]byte
	setClipboardBytes(format, buf[:])
}

func registerClipboardFormat(name string) uintptr {
	ptr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0
	}
	format, _, _ := procRegisterClipboardFormatW.Call(uintptr(unsafe.Pointer(ptr)))
	return format
}

func windowsClipboardSequenceNumber() int64 {
	seq, _, _ := procGetClipboardSequenceNumber.Call()
	return int64(seq)
}

func (windowsConcealedClipboardBackend) SetConcealedText(text string) (int64, bool) {
	concealedClipboardMu.Lock()
	defer concealedClipboardMu.Unlock()
	// 确保 OpenClipboard / CloseClipboard 在同一 OS 线程上执行，避免协程切线程导致剪贴板锁未释放
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if r, _, _ := procOpenClipboard.Call(0); r == 0 {
		return 0, false
	}
	procEmptyClipboard.Call()

	utf16, err := windows.UTF16FromString(text)
	if err != nil {
		procCloseClipboard.Call()
		return 0, false
	}
	// 额外补一个 NUL 终止符（双 NUL 结尾）以满足 CF_UNICODETEXT 惯例
	buf := make([]byte, (len(utf16)+1)*2)
	for i, ch := range utf16 {
		buf[i*2] = byte(ch)
		buf[i*2+1] = byte(ch >> 8)
	}
	h := globalAllocBytes(buf)
	if h == 0 {
		procCloseClipboard.Call()
		return 0, false
	}
	if ret, _, _ := procSetClipboardData.Call(cfUnicodeText, h); ret == 0 {
		procGlobalFree.Call(h)
		procCloseClipboard.Call()
		return 0, false
	}

	// Windows 11 剪贴板历史与云同步/VIS 监控排除标记
	setClipboardDWORDZero(registerClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"))
	setClipboardDWORDZero(registerClipboardFormat("CanIncludeInClipboardHistory"))

	procCloseClipboard.Call()
	return windowsClipboardSequenceNumber(), true
}

func (windowsConcealedClipboardBackend) ClearIfSequenceUnchanged(expectedSeq int64) bool {
	concealedClipboardMu.Lock()
	defer concealedClipboardMu.Unlock()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if windowsClipboardSequenceNumber() != expectedSeq {
		return false
	}
	if r, _, _ := procOpenClipboard.Call(0); r == 0 {
		return false
	}
	procEmptyClipboard.Call()
	procCloseClipboard.Call()
	return true
}
