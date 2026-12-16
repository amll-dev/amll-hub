package middleware

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func runConcurrentRoleChecks(t *testing.T, rc *cachedReviewer) int32 {
	t.Helper()
	const workers = 64
	var loads atomic.Int32
	loader := func(context.Context) ([]string, error) {
		loads.Add(1)
		time.Sleep(20 * time.Millisecond)
		return []string{"alice", "bob"}, nil
	}

	var wg sync.WaitGroup
	errs := make(chan error, workers)
	start := make(chan struct{})
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			name := "alice"
			if i%2 == 1 {
				name = "bob"
			}
			ok, err := rc.check(ctx, name, loader)
			if err != nil {
				errs <- fmt.Errorf("worker %d: %w", i, err)
				return
			}
			if !ok {
				errs <- fmt.Errorf("worker %d: got ok=false", i)
			}
		}(i)
	}
	close(start)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	return loads.Load()
}

func TestCachedReviewerCheckSingleflightCold(t *testing.T) {
	rc := &cachedReviewer{ttl: time.Minute}
	if got := runConcurrentRoleChecks(t, rc); got != 1 {
		t.Fatalf("load called %d times, want 1", got)
	}
}

func TestCachedReviewerCheckSingleflightExpired(t *testing.T) {
	rc := &cachedReviewer{ttl: time.Minute}
	if got := runConcurrentRoleChecks(t, rc); got != 1 {
		t.Fatalf("warmup load called %d times, want 1", got)
	}
	rc.mu.Lock()
	rc.expireAt = time.Now().Add(-time.Second)
	rc.mu.Unlock()

	if got := runConcurrentRoleChecks(t, rc); got != 1 {
		t.Fatalf("expired reload called %d times, want 1", got)
	}
}
