// Package server wires the Synthicate HTTP API (MongoDB, search client, WebSocket hub, router)
// and runs it until the context ends. Used by cmd/server and the Windows app (cmd/synthicate).
package server

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/api"
	"github.com/Erickln/Synthicate/backend/internal/config"
	"github.com/Erickln/Synthicate/backend/internal/hub"
	"github.com/Erickln/Synthicate/backend/internal/room"
	"github.com/Erickln/Synthicate/backend/internal/search"
	"github.com/Erickln/Synthicate/backend/internal/store"
)

// MinCohostSecret: a shorter COHOST_NICKNAME gets a startup warning (it works like a password).
const MinCohostSecret = 10

// Options are extras for embedding the server.
type Options struct {
	// Static serves the app (e.g. the copy built into the Windows app); overrides cfg.StaticDir.
	Static http.Handler
	// OnListening runs once the port is open.
	OnListening func()
}

// Run serves until ctx ends (then shuts down gracefully: WebSocket clients reconnect, rooms are
// saved) or the listener fails.
func Run(ctx context.Context, cfg config.Config, logger *slog.Logger, opts Options) error {
	var err error
	connectCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	client, err := store.Connect(connectCtx, cfg.MongoURI)
	if err != nil {
		return err
	}
	defer func() { _ = client.Disconnect(context.Background()) }()
	db := client.Database(cfg.MongoDB)
	if err := store.EnsureIndexes(connectCtx, db); err != nil {
		return err
	}
	logger.Info("mongo connected", "db", cfg.MongoDB)

	searchClient := search.NewClient(cfg.SearchServiceURL, cfg.SearchTimeout, search.NewCache(cfg.SearchCacheTTL, cfg.SearchCacheMax))
	rooms := room.NewRepository(db, cfg.RoomTTL)
	hubOpts := hub.Options{
		RoomTTL:        cfg.RoomTTL,
		HostGrace:      cfg.HostGrace,
		IdleUnload:     cfg.RoomIdleUnload,
		MaxClients:     cfg.MaxClientsPerRoom,
		AutoplayTarget: cfg.AutoplayTarget,
		AllowedOrigins: cfg.AllowedOrigins,
		Logger:         logger,
	}
	if cfg.CatalogEnforce {
		hubOpts.Catalog = searchClient
	}
	hubOpts.Importer = searchClient
	if cfg.AutoplaySource == "auto" {
		hubOpts.ForYou = searchClient // used only while a YouTube Music account is connected
	}
	hubOpts.CohostNickname = cfg.CohostNickname
	hubOpts.Account = searchClient
	hubOpts.History = searchClient // used only while a YouTube Music account is connected
	wsHub := hub.New(rooms, searchClient, hubOpts)
	logger.Info("youtube music catalog enforcement", "enabled", cfg.CatalogEnforce)
	logger.Info("autoplay", "source", cfg.AutoplaySource, "cohostName", cfg.CohostNickname != "")
	if n := len([]rune(cfg.CohostNickname)); n > 0 && n < MinCohostSecret {
		logger.Warn("COHOST_NICKNAME is short: it works like a password, use 10 or more characters")
	}
	sessions := hub.NewSessions(wsHub, rooms)
	static := opts.Static
	if static == nil && cfg.StaticDir != "" {
		if static, err = api.StaticHandler(cfg.StaticDir); err != nil {
			return err
		}
		logger.Info("serving frontend", "dir", cfg.StaticDir)
	}
	if cfg.PublicURL != "" {
		logger.Info("public URL", "url", cfg.PublicURL)
	}
	handler := api.NewRouter(api.Deps{
		Rooms:          rooms,
		WS:             wsHub.Handler(),
		Static:         static,
		Sessions:       sessions,
		Presence:       sessions,
		Lyrics:         searchClient,
		Catalog:        searchClient,
		PublicURL:      cfg.PublicURL,
		HostOnlyRooms:  cfg.HostOnlyRooms,
		AllowedOrigins: cfg.AllowedOrigins,
		AllowedHosts:   cfg.AllowedHosts,
		Search:         searchClient,
		PingMongo:      func(ctx context.Context) error { return store.Ping(ctx, client) },
		Logger:         logger,
	})

	srv := &http.Server{
		Addr:              net.JoinHostPort(cfg.BindAddr, cfg.Port),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	errCh := make(chan error, 1)
	ln, err := net.Listen("tcp", srv.Addr)
	if err != nil {
		return err
	}
	go func() {
		logger.Info("listening", "addr", srv.Addr, "searchService", cfg.SearchServiceURL)
		errCh <- srv.Serve(ln)
	}()
	if opts.OnListening != nil {
		opts.OnListening()
	}

	select {
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		logger.Info("shutting down")
	}
	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancelShutdown()
	// Stop accepting requests, then disconnect WebSockets (1001: clients reconnect) and flush rooms.
	err = srv.Shutdown(shutdownCtx)
	if herr := wsHub.Shutdown(shutdownCtx); herr != nil {
		logger.Error("hub shutdown incomplete", "err", herr)
	}
	return err
}
