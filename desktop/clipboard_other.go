//go:build !darwin && !windows && lite

package main

type unsupportedConcealedClipboardBackend struct{}

func defaultConcealedClipboardBackend() concealedClipboardBackend {
	return unsupportedConcealedClipboardBackend{}
}

func (unsupportedConcealedClipboardBackend) SetConcealedText(string) (int64, bool) {
	return 0, false
}

func (unsupportedConcealedClipboardBackend) ClearIfSequenceUnchanged(int64) bool {
	return false
}
