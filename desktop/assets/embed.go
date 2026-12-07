package assets

import _ "embed"

//go:embed icons/appicon.png
var AppIconPNG []byte

//go:embed icons/tray-color.png
var TrayColorPNG []byte

//go:embed icons/tray-color-unread.png
var TrayColorUnreadPNG []byte

//go:embed icons/tray-color.ico
var TrayColorICO []byte

//go:embed icons/tray-color-unread.ico
var TrayColorUnreadICO []byte

//go:embed icons/tray-mac-template.png
var TrayMacTemplatePNG []byte

//go:embed icons/tray-mac-unread.png
var TrayMacUnreadPNG []byte
