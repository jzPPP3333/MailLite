//go:build !lite

package main

type otpClipboardState struct{}

func (c *DesktopController) initClipboard() {}

func (c *DesktopController) CopyConcealedOTP(text string) error {
	return c.CopyText(text)
}

func (c *DesktopController) cancelClipboardClearTimer() {}
