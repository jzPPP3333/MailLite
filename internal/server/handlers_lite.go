//go:build lite

package server

func (s *Server) registerFullEditionRoutes() {}

func (s *Server) StartAutoUpdater() {}

func (s *Server) reloadAutoUpdater() {}

func (s *Server) StopAutoUpdater() {}
