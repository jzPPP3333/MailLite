//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

func resolveMacTrafficLightCoords(route string) (left float64, centerY float64) {
	if effectiveWindowRoute(route) == "/tg" {
		return 16.0, 27.0
	}
	return 22.0, 38.0
}

func syncMacTrafficLights(_ *application.WebviewWindow, _ string) {}
