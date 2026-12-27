package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"strconv"
	"time"
)

type poolConfig struct {
	open, idle                int
	lifetime, lock, statement time.Duration
}

func poolSettings(sqlite bool) (poolConfig, error) {
	p := poolConfig{idle: -1}
	for name, ptr := range map[string]*int{"OPEN": &p.open, "IDLE": &p.idle} {
		if raw := os.Getenv("KIMEPOP_DB_" + name); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 0 || n > 65535 || name == "OPEN" && n == 0 {
				return p, fmt.Errorf("invalid KIMEPOP_DB_%s", name)
			}
			*ptr = n
		}
	}
	for name, ptr := range map[string]*time.Duration{"LIFETIME": &p.lifetime, "LOCK_TIMEOUT": &p.lock, "STATEMENT_TIMEOUT": &p.statement} {
		if raw := os.Getenv("KIMEPOP_DB_" + name); raw != "" {
			d, err := time.ParseDuration(raw)
			if err != nil || d < time.Millisecond || d > 7*24*time.Hour {
				return p, fmt.Errorf("invalid KIMEPOP_DB_%s", name)
			}
			*ptr = d
		}
	}
	if sqlite {
		if p.open > 1 || p.idle > 1 {
			return p, fmt.Errorf("SQLite requires a single connection")
		}
		p.open = 1
		if p.lock == 0 {
			p.lock = 5 * time.Second
		}
	}
	if p.open > 0 && p.idle > p.open {
		return p, fmt.Errorf("idle limit exceeds pool size")
	}
	return p, nil
}
func (p poolConfig) configure(db *sql.DB) {
	if p.open > 0 {
		db.SetMaxOpenConns(p.open)
	}
	if p.idle >= 0 {
		db.SetMaxIdleConns(p.idle)
	}
	db.SetConnMaxLifetime(p.lifetime)
}
func (p poolConfig) localTimeouts(ctx context.Context, tx *sql.Tx) error {
	for _, setting := range []struct {
		name  string
		value time.Duration
	}{{"lock_timeout", p.lock}, {"statement_timeout", p.statement}} {
		if setting.value == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, "SELECT set_config($1,$2,true)", setting.name, strconv.FormatInt(setting.value.Milliseconds(), 10)+"ms"); err != nil {
			return err
		}
	}
	return nil
}
