//go:build !windows

package main

import "os"

func terminateProcessHard(code int) {
	os.Exit(code)
}

func finishDesktopProcessExit(_ int) {}
