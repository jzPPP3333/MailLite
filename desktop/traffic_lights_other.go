//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

func resolveMacTrafficLightCoords(route string, classicLayout string) (left float64, centerY float64) {
	if effectiveWindowRoute(route) == "/tg" {
		return 16.0, 27.0
	}
	if effectiveClassicLayout(classicLayout) == "tri-islands" {
		return 22.0, 38.0
	}
	return 16.0, 28.0
}

func syncMacTrafficLights(_ *application.WebviewWindow, _ string, _ string) {}
