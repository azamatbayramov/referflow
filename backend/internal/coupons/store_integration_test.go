//go:build integration

package coupons

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/azamatbayramov/referflow/backend/internal/auth"
	"github.com/azamatbayramov/referflow/backend/internal/clients"
	"github.com/azamatbayramov/referflow/backend/migrations"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"
)

func database(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is required")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	var random [8]byte
	_, _ = rand.Read(random[:])
	schema := "coupons_test_" + hex.EncodeToString(random[:])
	if _, err := admin.Exec(ctx, `CREATE SCHEMA `+schema); err != nil {
		t.Fatal(err)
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
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := admin.Exec(ctx, `DROP SCHEMA `+schema+` CASCADE`); err != nil {
			t.Error(err)
		}
		admin.Close()
	})
	if err := migrations.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	return pool
}
func owner(t *testing.T, pool *pgxpool.Pool, login string) (string, string) {
	t.Helper()
	ctx := context.Background()
	store := auth.Store{Pool: pool}
	secret := make([]byte, 32)
	_, _ = rand.Read(secret)
	if err := store.CreateAccount(ctx, login, "Тестовый специалист", base64.RawURLEncoding.EncodeToString(secret)); err != nil {
		t.Fatal(err)
	}
	user, _, err := store.Account(ctx, login)
	if err != nil {
		t.Fatal(err)
	}
	token := base64.RawURLEncoding.EncodeToString(secret)
	sum := sha256.Sum256([]byte(token))
	if _, err := store.CreateSession(ctx, user.ID, sum[:], nil, time.Hour); err != nil {
		t.Fatal(err)
	}
	return user.ID, token
}
func baseInput() Input {
	one := 1
	three := 3
	return Input{DiscountType: "percent", Value: "12.50", TotalLimit: &three, PerClientLimit: &one, Restrictions: "Тестовое ограничение\nВторая строка"}
}
func TestPostgresCouponIssuanceRevocationAndIsolation(t *testing.T) {
	pool := database(t)
	ctx := context.Background()
	a, token := owner(t, pool, "first")
	b, otherToken := owner(t, pool, "second")
	store := Store{Pool: pool}
	key, _ := newUUID()
	in := baseInput()
	refKey, _ := newUUID()
	ref, _, err := (clients.Store{Pool: pool}).Create(ctx, a, refKey, clients.Input{Name: "Рекомендатель Тестовый"})
	if err != nil {
		t.Fatal(err)
	}
	in.ReferrerClientID = &ref.ID
	hAuth, err := auth.NewHandler(auth.Store{Pool: pool}, auth.Options{Origins: []string{"https://referflow.example"}, SessionTTL: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	csrfFor := func(token string) string {
		r := httptest.NewRequest("GET", "/api/auth/session", nil)
		r.AddCookie(&http.Cookie{Name: "referflow_session", Value: token})
		w := httptest.NewRecorder()
		hAuth.ServeHTTP(w, r)
		var s auth.Session
		_ = json.Unmarshal(w.Body.Bytes(), &s)
		return s.CSRFToken
	}
	csrf, otherCSRF := csrfFor(token), csrfFor(otherToken)
	h := hAuth.Protect(Handler{Store: store})
	call := func(method, path string, body any, token, csrf, key string) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(data))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "https://referflow.example")
		r.Header.Set("X-CSRF-Token", csrf)
		r.Header.Set("Idempotency-Key", key)
		if token != "" {
			r.AddCookie(&http.Cookie{Name: "referflow_session", Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := call("POST", "/api/coupons", in, "", "", key); w.Code != 401 {
		t.Fatal("anonymous issuance", w.Code)
	}
	if w := call("POST", "/api/coupons", in, token, "", key); w.Code != 403 {
		t.Fatal("CSRF bypass", w.Code)
	}
	var wg sync.WaitGroup
	results := make(chan *httptest.ResponseRecorder, 12)
	for range 12 {
		wg.Add(1)
		go func() { defer wg.Done(); results <- call("POST", "/api/coupons", in, token, csrf, key) }()
	}
	wg.Wait()
	close(results)
	var c Coupon
	created := 0
	for w := range results {
		if w.Code == 201 {
			created++
		} else if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		var got Coupon
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if c.ID != "" && c.ID != got.ID {
			t.Fatal("duplicate issuance")
		}
		c = got
	}
	if created != 1 || len(c.Code) != 6 || c.ID[14] != '4' || c.ReferrerName == nil || *c.ReferrerName != "Рекомендатель Тестовый" {
		t.Fatal("incorrect issued coupon", created, c)
	}
	if w := call("GET", "/api/coupons/"+c.ID, nil, otherToken, otherCSRF, ""); w.Code != 404 {
		t.Fatal("foreign coupon exposed", w.Code)
	}
	if w := call("POST", "/api/coupons/"+c.ID+"/revoke", map[string]string{"reason": "Foreign"}, otherToken, otherCSRF, ""); w.Code != 404 {
		t.Fatal("foreign revocation", w.Code)
	}
	foreignKey, _ := newUUID()
	if _, _, err := store.Create(ctx, b, foreignKey, in); err != ErrInvalid {
		t.Fatal("foreign referrer accepted", err)
	}
	takenKey, _ := newUUID()
	another, _, err := store.Create(ctx, a, takenKey, in)
	if err != nil || another.Code == c.Code {
		t.Fatal("number reused", err)
	}
	assertReserved := func() {
		_, err := pool.Exec(ctx, `UPDATE coupons SET code=$1 WHERE id=$2`, c.Code, another.ID)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
			t.Fatal("reserved number reused", err)
		}
	}
	assertReserved()
	for _, override := range []string{c.Code, ""} {
		manualKey, _ := newUUID()
		w := call("POST", "/api/coupons", map[string]any{"code": override, "discount_type": "fixed", "value": "10"}, token, csrf, manualKey)
		if w.Code != 400 {
			t.Fatal("caller selected coupon number", w.Code)
		}
	}
	altered := in
	altered.Value = "13"
	if _, _, err := store.Create(ctx, a, key, altered); err != ErrConflict {
		t.Fatal("key payload conflict ignored", err)
	}
	for range 2 {
		p, err := store.Search(ctx, a, Search{Code: c.Code[:3] + "-" + c.Code[3:]})
		if err != nil || len(p.Items) != 1 || p.Items[0].UsedCount != 0 {
			t.Fatal("lookup consumed coupon", err)
		}
	}
	if p, err := store.Search(ctx, b, Search{}); err != nil || len(p.Items) != 0 {
		t.Fatal("foreign list exposed")
	}
	wg = sync.WaitGroup{}
	revocations := make(chan error, 12)
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := store.Revoke(ctx, a, c.ID, "Ошибка выдачи")
			revocations <- err
		}()
	}
	wg.Wait()
	close(revocations)
	for err := range revocations {
		if err != nil {
			t.Fatal(err)
		}
	}
	saved, events, err := store.Get(ctx, a, c.ID)
	if err != nil || saved.Status != "revoked" || saved.UsedCount != 0 || len(events) != 2 {
		t.Fatal("revocation lost audit or counted use", err, events)
	}
	replay, repeated, err := store.Create(ctx, a, key, in)
	if err != nil || !repeated || replay.Status != "revoked" || replay.ID != c.ID {
		t.Fatal("retry revived coupon", err)
	}
	assertReserved()
	other := in
	other.ReferrerClientID = nil
	if _, _, err := store.Create(ctx, b, takenKey, other); err != nil {
		t.Fatal("owner namespace collided", err)
	}
	expired := baseInput()
	expired.DiscountType = "fixed"
	expired.Value = "200,25"
	expired.TotalLimit = nil
	expired.PerClientLimit = nil
	date := "2020-01-01"
	expired.ExpiresOn = &date
	expiredKey, _ := newUUID()
	old, _, err := store.Create(ctx, a, expiredKey, expired)
	if err != nil || old.Status != "expired" || old.Value != "200.25" || old.TotalLimit != nil || old.PerClientLimit != nil {
		t.Fatal("expired/unlimited/fixed coupon", err, old)
	}
	defaultsKey, _ := newUUID()
	w := call("POST", "/api/coupons", map[string]any{"discount_type": "fixed", "value": "10.00"}, token, csrf, defaultsKey)
	var defaults Coupon
	_ = json.Unmarshal(w.Body.Bytes(), &defaults)
	if w.Code != 201 || defaults.PerClientLimit == nil || *defaults.PerClientLimit != 1 || defaults.TotalLimit != nil {
		t.Fatal("default personal budget", w.Code, w.Body.String())
	}
	// The shared lookup budget applies to details and searches for this owner only.
	if _, err := pool.Exec(ctx, `INSERT INTO coupon_lookup_limits(specialist_id,attempts,resets_at) VALUES($1,120,now()+interval '1 minute') ON CONFLICT(specialist_id) DO UPDATE SET attempts=120,resets_at=now()+interval '1 minute'`, a); err != nil {
		t.Fatal(err)
	}
	if w := call("POST", "/api/coupons/search", Search{}, token, csrf, ""); w.Code != 429 || w.Header().Get("Retry-After") != "60" {
		t.Fatal("search budget bypassed", w.Code)
	}
	if w := call("GET", "/api/coupons/"+c.ID, nil, token, csrf, ""); w.Code != 429 {
		t.Fatal("detail budget bypassed", w.Code)
	}
	if ok, err := store.AllowLookup(ctx, b); err != nil || !ok {
		t.Fatal("other specialist budget affected", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE coupon_lookup_limits SET resets_at=now()-interval '1 second' WHERE specialist_id=$1`, a); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.AllowLookup(ctx, a); err != nil || !ok {
		t.Fatal("lookup budget did not recover", err)
	}
}
func TestPostgresGeneratedCodesAndBudgetConcurrency(t *testing.T) {
	pool := database(t)
	ctx := context.Background()
	a, _ := owner(t, pool, "codes")
	store := Store{Pool: pool}
	codes := map[string]bool{}
	for range 15 {
		key, _ := newUUID()
		c, _, err := store.Create(ctx, a, key, baseInput())
		if err != nil || len(c.Code) != 6 || codes[c.Code] {
			t.Fatal("invalid auto-number", err, c.Code)
		}
		codes[c.Code] = true
	}
	if _, err := pool.Exec(ctx, `INSERT INTO coupon_lookup_limits(specialist_id,attempts,resets_at) VALUES($1,115,now()+interval '1 minute')`, a); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan bool, 20)
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() { defer wg.Done(); ok, err := store.AllowLookup(ctx, a); results <- ok; errs <- err }()
	}
	wg.Wait()
	close(results)
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	count := 0
	for ok := range results {
		if ok {
			count++
		}
	}
	if count != 5 {
		t.Fatal("concurrent lookup budget exceeded", count)
	}
}

// waitForBlock observes PostgreSQL's wait graph rather than inferring a lock from timing.
func waitForBlock(ctx context.Context, t *testing.T, pool *pgxpool.Pool, application string, blocker int32) int32 {
	t.Helper()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		var pid int32
		err := pool.QueryRow(ctx, `SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND $2=ANY(pg_blocking_pids(pid))`, application, blocker).Scan(&pid)
		if err == nil {
			return pid
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			t.Fatal(err)
		}
		select {
		case <-ctx.Done():
			t.Fatalf("waiting for database lock: %v", ctx.Err())
		case <-ticker.C:
		}
	}
}

func TestPostgresCreateReferrerLock(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name            string
		archiveFirst    bool
		rollbackArchive bool
		cancelIssuance  bool
	}{
		{name: "archive commits before issuance", archiveFirst: true},
		{name: "archive rolls back before issuance", archiveFirst: true, rollbackArchive: true},
		{name: "canceled issuance reports database error", archiveFirst: true, cancelIssuance: true},
		{name: "issuance commits before archive"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			// An exclusive event-table lock pauses issuance; each case needs its own schema.
			pool := database(t)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			ownerID, _ := owner(t, pool, "lock-owner")
			key, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			client, _, err := (clients.Store{Pool: pool}).Create(ctx, ownerID, key, clients.Input{Name: "Referrer"})
			if err != nil {
				t.Fatal(err)
			}
			templateKey, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			template, _, err := (Store{Pool: pool}).SaveTemplate(ctx, ownerID, "", templateKey, TemplateInput{Name: "Template", DiscountType: "percent", Value: "12.50"})
			if err != nil {
				t.Fatal(err)
			}
			in := baseInput()
			in.ReferrerClientID = &client.ID
			in.TemplateID = &template.ID
			issueKey, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			cfg := pool.Config()
			cfg.ConnConfig.RuntimeParams["application_name"] = "referrer-issuance"
			issuePool, err := pgxpool.NewWithConfig(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(issuePool.Close)
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
				defer stop()
				_ = tx.Rollback(cleanup)
			})
			var blocker int32
			if err := tx.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&blocker); err != nil {
				t.Fatal(err)
			}
			if tt.archiveFirst {
				if _, err := tx.Exec(ctx, `UPDATE clients SET archived=true WHERE specialist_id=$1 AND id=$2`, ownerID, client.ID); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, err := tx.Exec(ctx, `LOCK TABLE coupon_events IN ACCESS EXCLUSIVE MODE`); err != nil {
					t.Fatal(err)
				}
			}
			type result struct {
				coupon Coupon
				replay bool
				err    error
			}
			results := make(chan result, 1)
			issueCtx, cancelIssue := context.WithCancel(ctx)
			defer cancelIssue()
			go func() {
				c, replay, err := (Store{Pool: issuePool}).Create(issueCtx, ownerID, issueKey, in)
				results <- result{c, replay, err}
			}()
			issuePID := waitForBlock(ctx, t, pool, "referrer-issuance", blocker)
			if tt.archiveFirst {
				// While waiting on the client, issuance must already hold the template lock.
				cfg := pool.Config()
				cfg.ConnConfig.RuntimeParams["application_name"] = "template-update"
				other, err := pgxpool.NewWithConfig(ctx, cfg)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(other.Close)
				updated := make(chan error, 1)
				go func() {
					_, err := other.Exec(ctx, `UPDATE coupon_templates SET archived=true WHERE specialist_id=$1 AND id=$2`, ownerID, template.ID)
					updated <- err
				}()
				waitForBlock(ctx, t, pool, "template-update", issuePID)
				var got result
				if tt.cancelIssuance {
					cancelIssue()
					select {
					case got = <-results:
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
				}
				if tt.rollbackArchive || tt.cancelIssuance {
					err = tx.Rollback(ctx)
				} else {
					err = tx.Commit(ctx)
				}
				if err != nil {
					t.Fatal(err)
				}
				if !tt.cancelIssuance {
					select {
					case got = <-results:
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
				}
				if tt.cancelIssuance {
					if !errors.Is(got.err, context.Canceled) || got.replay || got.coupon.ID != "" {
						t.Fatalf("issuance: %+v", got)
					}
				} else if tt.rollbackArchive {
					if got.err != nil || got.replay || got.coupon.ID == "" {
						t.Fatalf("issuance: %+v", got)
					}
				} else if !errors.Is(got.err, ErrInvalid) || got.replay || got.coupon.ID != "" {
					t.Fatalf("issuance: %+v", got)
				}
				select {
				case err := <-updated:
					if err != nil {
						t.Fatal(err)
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			} else {
				cfg := pool.Config()
				cfg.ConnConfig.RuntimeParams["application_name"] = "client-archive"
				other, err := pgxpool.NewWithConfig(ctx, cfg)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(other.Close)
				archived := make(chan error, 1)
				go func() {
					_, err := other.Exec(ctx, `UPDATE clients SET archived=true WHERE specialist_id=$1 AND id=$2`, ownerID, client.ID)
					archived <- err
				}()
				waitForBlock(ctx, t, pool, "client-archive", issuePID)
				if err := tx.Commit(ctx); err != nil {
					t.Fatal(err)
				}
				select {
				case got := <-results:
					if got.err != nil || got.replay || got.coupon.ID == "" {
						t.Fatalf("issuance: %+v", got)
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				select {
				case err := <-archived:
					if err != nil {
						t.Fatal(err)
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
			want := 1
			if tt.archiveFirst && !tt.rollbackArchive {
				want = 0
			}
			var coupons, events int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM coupons WHERE specialist_id=$1 AND creation_key=$2`, ownerID, issueKey).Scan(&coupons); err != nil {
				t.Fatal(err)
			}
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM coupon_events WHERE specialist_id=$1`, ownerID).Scan(&events); err != nil {
				t.Fatal(err)
			}
			if coupons != want || events != want {
				t.Fatalf("persisted coupons=%d events=%d, want %d", coupons, events, want)
			}
		})
	}
}

func TestPostgresCreateReferrerValidationAndReplay(t *testing.T) {
	t.Parallel()
	pool := database(t)
	tests := []struct {
		name     string
		referrer string
		wantErr  error
	}{
		{name: "without a referrer"},
		{name: "with an active referrer", referrer: "active"},
		{name: "with an archived referrer", referrer: "archived", wantErr: ErrInvalid},
		{name: "with another specialist's referrer", referrer: "foreign", wantErr: ErrInvalid},
		{name: "with a missing referrer", referrer: "missing", wantErr: ErrInvalid},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			login, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			ownerID, _ := owner(t, pool, login)
			clientOwner := ownerID
			if tt.referrer == "foreign" {
				clientOwner, _ = owner(t, pool, "foreign-"+login)
			}
			key, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			client, _, err := (clients.Store{Pool: pool}).Create(ctx, clientOwner, key, clients.Input{Name: "Referrer"})
			if err != nil {
				t.Fatal(err)
			}
			if tt.referrer == "archived" {
				if _, err := pool.Exec(ctx, `UPDATE clients SET archived=true WHERE id=$1`, client.ID); err != nil {
					t.Fatal(err)
				}
			}
			in := baseInput()
			if tt.referrer == "missing" {
				client.ID, err = newUUID()
				if err != nil {
					t.Fatal(err)
				}
			}
			if tt.referrer != "" {
				in.ReferrerClientID = &client.ID
			}
			issueKey, err := newUUID()
			if err != nil {
				t.Fatal(err)
			}
			store := Store{Pool: pool}
			got, replay, err := store.Create(ctx, ownerID, issueKey, in)
			if !errors.Is(err, tt.wantErr) || replay {
				t.Fatalf("create: replay=%v err=%v", replay, err)
			}
			want := 0
			if tt.wantErr == nil {
				want = 1
				if got.ID == "" || (in.ReferrerClientID == nil) != (got.ReferrerClientID == nil) {
					t.Fatalf("unexpected coupon: %+v", got)
				}
				if in.ReferrerClientID != nil && *got.ReferrerClientID != *in.ReferrerClientID {
					t.Fatal("incorrect referrer")
				}
				if tt.referrer == "active" {
					if _, err := pool.Exec(ctx, `UPDATE clients SET archived=true WHERE id=$1`, client.ID); err != nil {
						t.Fatal(err)
					}
					again, replay, err := store.Create(ctx, ownerID, issueKey, in)
					if err != nil || !replay || again.ID != got.ID {
						t.Fatalf("replay: %+v %v %v", again, replay, err)
					}
					changed := in
					changed.Value = "13"
					_, replay, err = store.Create(ctx, ownerID, issueKey, changed)
					if !errors.Is(err, ErrConflict) || replay {
						t.Fatalf("conflict: %v %v", replay, err)
					}
				}
			} else if got.ID != "" {
				t.Fatalf("unexpected coupon: %+v", got)
			}
			var count, events int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM coupons WHERE specialist_id=$1`, ownerID).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM coupon_events WHERE specialist_id=$1`, ownerID).Scan(&events); err != nil {
				t.Fatal(err)
			}
			if count != want || events != want {
				t.Fatalf("coupons=%d events=%d, want %d", count, events, want)
			}
		})
	}
}
