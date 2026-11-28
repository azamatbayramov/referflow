//go:build integration

package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azamatbayramov/referflow/backend/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
)

func database(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is required for PostgreSQL integration tests")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	random := make([]byte, 8)
	if _, err := rand.Read(random); err != nil {
		t.Fatal(err)
	}
	schema := "auth_test_" + hex.EncodeToString(random)
	if _, err := admin.Exec(ctx, `CREATE SCHEMA `+schema); err != nil {
		admin.Close()
		t.Fatal("cannot create isolated test schema")
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// This random schema is created by this test; no existing data is touched.
		if _, err := admin.Exec(cleanup, `DROP SCHEMA `+schema+` CASCADE`); err != nil {
			t.Error("test schema cleanup failed")
		}
		admin.Close()
	})
	return pool
}
func TestPostgresMigrationsAndSessions(t *testing.T) {
	pool := database(t)
	ctx := context.Background()
	if err := migrations.Check(ctx, pool); err == nil {
		t.Fatal("unmigrated database was ready")
	}
	var wg sync.WaitGroup
	failures := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); failures <- migrations.Up(ctx, pool) }()
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := migrations.Up(ctx, pool); err != nil {
		t.Fatal("repeated migration failed", err)
	}
	if err := migrations.Check(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM schema_migrations`).Scan(&count); err != nil || count != 8 {
		t.Fatal("unexpected applied migration count", count, err)
	}
	store := Store{Pool: pool}
	password := strings.Repeat("integration-", 3)
	if err := store.CreateAccount(ctx, "  OWNER ", "Тест", password); err != nil {
		t.Fatal(err)
	}
	if err := store.CreateAccount(ctx, "owner", "Другой", password); err == nil {
		t.Fatal("duplicate account accepted")
	}
	user, hash, err := store.Account(ctx, "owner")
	if err != nil || hash == password || !CheckPassword(hash, password) {
		t.Fatal("account persistence failed", err)
	}
	old := digest("old synthetic session token")
	if _, err := store.CreateSession(ctx, user.ID, old, nil, time.Hour); err != nil {
		t.Fatal(err)
	}
	current := digest("new synthetic session token")
	if _, err := store.CreateSession(ctx, user.ID, current, old, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Session(ctx, old); !errors.Is(err, ErrNotFound) {
		t.Fatal("rotation kept old token")
	}
	if got, err := store.Session(ctx, current); err != nil || got.User.ID != user.ID {
		t.Fatal("wrong owner", err)
	}
	if _, err := store.CreateSession(ctx, "00000000-0000-4000-8000-000000000000", digest("invalid owner"), current, time.Hour); err == nil {
		t.Fatal("unknown account got a session")
	}
	if _, err := store.Session(ctx, current); err != nil {
		t.Fatal("failed rotation deleted original session")
	}
	if _, err := pool.Exec(ctx, `UPDATE sessions SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1`, current); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Session(ctx, current); !errors.Is(err, ErrNotFound) {
		t.Fatal("expired session accepted")
	}
	if _, err := store.CreateSession(ctx, user.ID, current, nil, time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteSession(ctx, current); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Session(ctx, current); !errors.Is(err, ErrNotFound) {
		t.Fatal("logout token still usable")
	}
	if _, err := pool.Exec(ctx, `UPDATE schema_migrations SET checksum='altered'`); err != nil {
		t.Fatal(err)
	}
	if err := migrations.Up(ctx, pool); err == nil {
		t.Fatal("changed migration was silently accepted")
	}
	if err := migrations.Check(ctx, pool); err == nil {
		t.Fatal("changed migration was ready")
	}
}
func TestPostgresConcurrentLoginBudget(t *testing.T) {
	pool := database(t)
	ctx := context.Background()
	if err := migrations.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	store := Store{Pool: pool}
	results := make(chan bool, 30)
	failures := make(chan error, 30)
	var wg sync.WaitGroup
	for range 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			allowed, err := store.AllowLogin(ctx, "same-specialist")
			results <- allowed
			failures <- err
		}()
	}
	wg.Wait()
	close(results)
	close(failures)
	for err := range failures {
		if err != nil {
			t.Fatal(err)
		}
	}
	count := 0
	for allowed := range results {
		if allowed {
			count++
		}
	}
	if count != 10 {
		t.Fatalf("concurrent requests passed account budget: got %d, want 10", count)
	}
	if _, err := pool.Exec(ctx, `UPDATE login_limits SET resets_at=now()-interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	if allowed, err := store.AllowLogin(ctx, "same-specialist"); err != nil || !allowed {
		t.Fatal("budget did not recover", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE login_limits SET attempts=120 WHERE key='global'`); err != nil {
		t.Fatal(err)
	}
	if allowed, err := store.AllowLogin(ctx, "new-specialist"); err != nil || allowed {
		t.Fatal("global budget was bypassed", err)
	}
}

func TestPostgresLoginBudgetWaitsForRowLock(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		key     string
		expires bool
	}{
		{
			name:    "global window expires while waiting",
			key:     "global",
			expires: true,
		},
		{
			name:    "account window expires while waiting",
			key:     "account",
			expires: true,
		},
		{
			name: "global window remains active",
			key:  "global",
		},
		{
			name: "account window remains active",
			key:  "account",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			// Each case needs its own schema because the global budget and cleanup are shared.
			pool := database(t)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if err := migrations.Up(ctx, pool); err != nil {
				t.Fatal(err)
			}
			const login = "lock-test"
			accountKey := fmt.Sprintf("account:%x", sha256.Sum256([]byte(login)))
			key, limit := "global", 120
			if tt.key == "account" {
				key, limit = accountKey, 10
			}
			var expiry time.Time
			if err := pool.QueryRow(ctx, `INSERT INTO login_limits(key,attempts,resets_at)
				VALUES($1,$2,clock_timestamp()+interval '1 minute') RETURNING resets_at`,
				key, limit).Scan(&expiry); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, `INSERT INTO login_limits(key,attempts,resets_at)
				VALUES('obsolete',1,clock_timestamp()-interval '1 minute')`); err != nil {
				t.Fatal(err)
			}
			lock, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer rollback(lock)
			var pid int32
			if err := lock.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&pid); err != nil {
				t.Fatal(err)
			}
			if _, err := lock.Exec(ctx, `SELECT 1 FROM login_limits WHERE key=$1 FOR UPDATE`, key); err != nil {
				t.Fatal(err)
			}
			type result struct {
				allowed bool
				err     error
			}
			done := make(chan result, 1)
			go func() {
				allowed, err := (Store{Pool: pool}).AllowLogin(ctx, login)
				done <- result{allowed, err}
			}()
			// Observe the actual PostgreSQL lock wait, not a guessed scheduling delay.
			for {
				var blocked bool
				if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
					WHERE $1 = ANY(pg_blocking_pids(pid)))`, pid).Scan(&blocked); err != nil {
					t.Fatal(err)
				}
				if blocked {
					break
				}
				select {
				case r := <-done:
					t.Fatalf("request completed before blocking: %+v", r)
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				case <-time.After(10 * time.Millisecond):
				}
			}
			if tt.expires {
				// Set the deadline only after the request is confirmed blocked.
				if err := lock.QueryRow(ctx, `UPDATE login_limits SET resets_at=clock_timestamp()+interval '1 second'
					WHERE key=$1 RETURNING resets_at`, key).Scan(&expiry); err != nil {
					t.Fatal(err)
				}
				for {
					var expired bool
					if err := pool.QueryRow(ctx, `SELECT clock_timestamp() >= $1`, expiry).Scan(&expired); err != nil {
						t.Fatal(err)
					}
					if expired {
						break
					}
					select {
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					case <-time.After(10 * time.Millisecond):
					}
				}
			}
			if err := lock.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			var got result
			select {
			case got = <-done:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if got.err != nil || got.allowed != tt.expires {
				t.Fatalf("allowed=%v err=%v, want allowed=%v", got.allowed, got.err, tt.expires)
			}
			var attempts int
			var actualExpiry time.Time
			if err := pool.QueryRow(ctx, `SELECT attempts,resets_at FROM login_limits WHERE key=$1`, key).Scan(&attempts, &actualExpiry); err != nil {
				t.Fatal(err)
			}
			if tt.expires {
				if attempts != 1 || !actualExpiry.After(expiry) {
					t.Fatalf("window not restarted: attempts=%d expiry=%v", attempts, actualExpiry)
				}
			} else if attempts != limit+1 || !actualExpiry.Equal(expiry) {
				t.Fatalf("active window changed incorrectly: attempts=%d expiry=%v", attempts, actualExpiry)
			}
			var obsolete int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM login_limits WHERE key='obsolete'`).Scan(&obsolete); err != nil || obsolete != 0 {
				t.Fatalf("cleanup count=%d err=%v", obsolete, err)
			}
			var accountCount int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM login_limits WHERE key=$1`, accountKey).Scan(&accountCount); err != nil {
				t.Fatal(err)
			}
			if tt.key == "global" && !tt.expires && accountCount != 0 {
				t.Fatal("account budget changed after global denial")
			}
		})
	}
}

// waitForLoginBlock observes a database lock wait before the test releases it.
func waitForLoginBlock(t *testing.T, ctx context.Context, pool *pgxpool.Pool, blocker int32, done <-chan error) {
	t.Helper()
	for {
		var blocked bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
			WHERE $1 = ANY(pg_blocking_pids(pid)))`, blocker).Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			return
		}
		select {
		case err := <-done:
			t.Fatalf("request completed before blocking: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func TestPostgresLoginBudgetConcurrentInsert(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		commit   bool
		attempts int
	}{
		{
			name:     "competing insert commits",
			commit:   true,
			attempts: 2,
		},
		{
			name:     "competing insert rolls back",
			attempts: 1,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			// Global budget and cleanup require an isolated schema per case.
			pool := database(t)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if err := migrations.Up(ctx, pool); err != nil {
				t.Fatal(err)
			}
			blocker, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer rollback(blocker)
			var pid int32
			if err := blocker.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&pid); err != nil {
				t.Fatal(err)
			}
			if _, err := blocker.Exec(ctx, `INSERT INTO login_limits(key,attempts,resets_at)
				VALUES('global',1,clock_timestamp()+interval '1 minute')`); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				allowed, err := (Store{Pool: pool}).AllowLogin(ctx, "insert-race")
				if err == nil && !allowed {
					err = errors.New("login unexpectedly denied")
				}
				done <- err
			}()
			waitForLoginBlock(t, ctx, pool, pid, done)
			if tt.commit {
				err = blocker.Commit(ctx)
			} else {
				err = blocker.Rollback(ctx)
			}
			if err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			var attempts int
			var active bool
			if err := pool.QueryRow(ctx, `SELECT attempts,resets_at > clock_timestamp()
				FROM login_limits WHERE key='global'`).Scan(&attempts, &active); err != nil {
				t.Fatal(err)
			}
			if attempts != tt.attempts || !active {
				t.Fatalf("global attempts=%d active=%v, want attempts=%d and active", attempts, active, tt.attempts)
			}
			accountKey := fmt.Sprintf("account:%x", sha256.Sum256([]byte("insert-race")))
			if err := pool.QueryRow(ctx, `SELECT attempts FROM login_limits WHERE key=$1`, accountKey).Scan(&attempts); err != nil {
				t.Fatal(err)
			}
			if attempts != 1 {
				t.Fatalf("account attempts=%d, want 1", attempts)
			}
		})
	}
}

func TestPostgresLoginBudgetCancellationRollsBack(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
	}{
		{
			name: "cancellation while waiting for account budget",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			pool := database(t)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if err := migrations.Up(ctx, pool); err != nil {
				t.Fatal(err)
			}
			accountKey := fmt.Sprintf("account:%x", sha256.Sum256([]byte("cancel-test")))
			if _, err := pool.Exec(ctx, `INSERT INTO login_limits(key,attempts,resets_at)
				VALUES('global',4,clock_timestamp()+interval '1 minute'),
				($1,3,clock_timestamp()+interval '15 minutes'),
				('obsolete',1,clock_timestamp()-interval '1 minute')`, accountKey); err != nil {
				t.Fatal(err)
			}
			originalExpiry := make(map[string]time.Time)
			for _, key := range []string{"global", accountKey, "obsolete"} {
				var expiry time.Time
				if err := pool.QueryRow(ctx, `SELECT resets_at FROM login_limits WHERE key=$1`, key).Scan(&expiry); err != nil {
					t.Fatal(err)
				}
				originalExpiry[key] = expiry
			}
			blocker, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer rollback(blocker)
			var pid int32
			if err := blocker.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&pid); err != nil {
				t.Fatal(err)
			}
			if _, err := blocker.Exec(ctx, `SELECT 1 FROM login_limits WHERE key=$1 FOR UPDATE`, accountKey); err != nil {
				t.Fatal(err)
			}
			requestCtx, cancelRequest := context.WithCancel(ctx)
			defer cancelRequest()
			done := make(chan error, 1)
			go func() {
				_, err := (Store{Pool: pool}).AllowLogin(requestCtx, "cancel-test")
				done <- err
			}()
			waitForLoginBlock(t, ctx, pool, pid, done)
			cancelRequest()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("expected context cancellation, got %v", err)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if err := blocker.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
			for _, row := range []struct {
				key      string
				attempts int
			}{
				{"global", 4},
				{accountKey, 3},
				{"obsolete", 1},
			} {
				var attempts int
				var expiry time.Time
				if err := pool.QueryRow(ctx, `SELECT attempts,resets_at FROM login_limits WHERE key=$1`, row.key).Scan(&attempts, &expiry); err != nil {
					t.Fatal(err)
				}
				if attempts != row.attempts || !expiry.Equal(originalExpiry[row.key]) {
					t.Fatalf("key=%s attempts=%d expiry=%v, want attempts=%d expiry=%v",
						row.key, attempts, expiry, row.attempts, originalExpiry[row.key])
				}
			}
		})
	}
}

func TestPostgresLoginMigrationPreservesAccounts(t *testing.T) {
	pool := database(t)
	ctx := context.Background()
	// Reproduce an installation that already applied the original auth migration.
	initial, err := os.ReadFile("../../migrations/001_auth.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(initial)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `CREATE TABLE schema_migrations (
		version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)`, "001_auth.sql", fmt.Sprintf("%x", sha256.Sum256(initial))); err != nil {
		t.Fatal(err)
	}
	password := strings.Repeat("old-account-", 2)
	hash, err := HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	const userID = "a79cc233-f07e-4c0e-8be0-cc1d6dc64170"
	const oldIdentifier = "specialist@example.test"
	if _, err := pool.Exec(ctx, `INSERT INTO specialists(id,email,name,password_hash) VALUES($1,$2,$3,$4)`, userID, oldIdentifier, "Существующий специалист", hash); err != nil {
		t.Fatal(err)
	}
	store := Store{Pool: pool}
	tokenHash := digest("synthetic session before login migration")
	if _, err := store.CreateSession(ctx, userID, tokenHash, nil, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AllowLogin(ctx, oldIdentifier); err != nil {
		t.Fatal(err)
	}
	if err := migrations.Check(ctx, pool); err == nil {
		t.Fatal("old schema is ready for new API")
	}
	for range 2 {
		if err := migrations.Up(ctx, pool); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrations.Check(ctx, pool); err != nil {
		t.Fatal(err)
	}
	user, savedHash, err := store.Account(ctx, oldIdentifier)
	if err != nil || user.ID != userID || user.Login != oldIdentifier || savedHash != hash || !CheckPassword(savedHash, password) {
		t.Fatal("migration changed account credentials", err)
	}
	if session, err := store.Session(ctx, tokenHash); err != nil || session.User != user {
		t.Fatal("migration lost the existing session", err)
	}
	var attempts int
	if err := pool.QueryRow(ctx, `SELECT attempts FROM login_limits WHERE key=$1`, fmt.Sprintf("account:%x", sha256.Sum256([]byte(oldIdentifier)))).Scan(&attempts); err != nil || attempts != 1 {
		t.Fatal("migration lost the account login budget", err)
	}
	if err := store.CreateAccount(ctx, "  Doctor_1  ", "Новый специалист", strings.Repeat("x", 8)); err != nil {
		t.Fatal("plain login with 8-character password rejected", err)
	}
	if err := store.CreateAccount(ctx, "DOCTOR_1", "Дубликат", strings.Repeat("y", 8)); err == nil {
		t.Fatal("case variant created a duplicate account")
	}
}
