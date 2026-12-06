//go:build lite

package server

import (
	"embed"
	"io/fs"
)

//go:embed all:dist_lite
var embeddedDistLite embed.FS

func distSubFS() (fs.FS, error) {
	return fs.Sub(embeddedDistLite, "dist_lite")
}
