package infrastructure

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

const (
	// defaultLeaderLeaseTTL 租约有效期：进程挂掉后最多这么久其它副本可以接手
	defaultLeaderLeaseTTL = 30 * time.Second
	// leaderRetryInterval 未抢到 / 失去租约后的重试间隔
	leaderRetryInterval = 10 * time.Second
	// leaderRedisErrorThreshold 连续 Redis 错误达到该次数后降级为直跑
	leaderRedisErrorThreshold = 3
	// leaderRecoveryProbeInterval 降级直跑期间探测 Redis 是否恢复的间隔
	leaderRecoveryProbeInterval = 30 * time.Second
)

// leaderRenewScript 只有仍持有租约的成员才能续期，避免旧主误续
var leaderRenewScript = redis.NewScript(`
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0
`)

// leaderReleaseScript 释放时确认仍是自己的租约
var leaderReleaseScript = redis.NewScript(`
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`)

// LeaderElector 基于 Redis 租约的单副本任务选主。
//
// QQ Bot 与定时同步这类任务只能有一个实例在跑：多副本会重复回复群消息、
// 重复消耗 GitHub 配额。抢不到租约的实例不启动任务，失去租约时任务 ctx 被取消；
// Redis 连续不可用时降级为直跑，并在降级期间探测 Redis，恢复后自动回到选主。
type LeaderElector struct {
	rdb    *redis.Client
	key    string
	name   string
	member string
	ttl    time.Duration

	mu          sync.Mutex
	holding     bool
	degraded    bool
	redisErrors int
	lastRenew   time.Time
}

// LeaderStatus 选主状态快照，供 /health 暴露
type LeaderStatus struct {
	Task        string `json:"task"`
	Holding     bool   `json:"holding"`
	Degraded    bool   `json:"degraded"`
	RedisErrors int    `json:"redisErrors"`
	LastRenewAt string `json:"lastRenewAt,omitempty"`
}

var (
	electorsMu sync.RWMutex
	electors   []*LeaderElector
)

// NewLeaderElector 创建选主器；ttl <= 0 时使用默认租约时长
func NewLeaderElector(rdb *redis.Client, name string, ttl time.Duration) *LeaderElector {
	if ttl <= 0 {
		ttl = defaultLeaderLeaseTTL
	}
	host, _ := os.Hostname()
	l := &LeaderElector{
		rdb:    rdb,
		key:    "amll-hub:leader:" + name,
		name:   name,
		member: fmt.Sprintf("%s-%d-%d", host, os.Getpid(), time.Now().UnixNano()),
		ttl:    ttl,
	}
	electorsMu.Lock()
	electors = append(electors, l)
	electorsMu.Unlock()
	return l
}

// LeaderStatuses 返回所有选主器的状态快照（未启用 Redis 时为空）
func LeaderStatuses() []LeaderStatus {
	electorsMu.RLock()
	defer electorsMu.RUnlock()

	out := make([]LeaderStatus, 0, len(electors))
	for _, l := range electors {
		l.mu.Lock()
		status := LeaderStatus{
			Task:        l.name,
			Holding:     l.holding,
			Degraded:    l.degraded,
			RedisErrors: l.redisErrors,
		}
		if !l.lastRenew.IsZero() {
			status.LastRenewAt = l.lastRenew.UTC().Format(time.RFC3339)
		}
		l.mu.Unlock()
		out = append(out, status)
	}
	return out
}

// Run 阻塞运行：抢到租约后执行 fn，失去租约或 fn 返回后重新参与竞选。
// rdb 为空（本地开发 / 未启用 Redis）时退化为直接运行。
func (l *LeaderElector) Run(ctx context.Context, fn func(context.Context)) {
	if l == nil || l.rdb == nil {
		fn(ctx)
		return
	}

	for ctx.Err() == nil {
		if !l.acquire(ctx) {
			// Redis 连续报错：不再空转等待，直接降级运行，避免任务静默停摆
			if l.markDegraded(fmt.Errorf("acquire 连续 %d 次失败", leaderRedisErrorThreshold)) {
				// 降级期间保留低频探活：Redis 恢复后主动结束直跑，回到正常选主，
				// 否则每个副本都会永久脱离选主，多副本长期重复执行。
				degradedCtx, cancelDegraded := context.WithCancel(ctx)
				go l.probeRecovery(degradedCtx, cancelDegraded)
				fn(degradedCtx)
				cancelDegraded()
				if ctx.Err() != nil {
					return
				}
				logrus.Infof("单副本任务 %s 结束降级直跑，重新参与选主", l.key)
				continue
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(leaderRetryInterval):
				continue
			}
		}

		leaderCtx, cancel := context.WithCancel(ctx)
		go l.renew(leaderCtx, cancel)
		fn(leaderCtx)
		cancel()
		l.release()

		if ctx.Err() != nil {
			return
		}
		logrus.Warnf("单副本任务 %s 已退出，重新参与选主", l.key)
		select {
		case <-ctx.Done():
			return
		case <-time.After(leaderRetryInterval):
		}
	}
}

// probeRecovery 降级期间低频探测 Redis；恢复后清除降级标记并取消当前任务，
// 由 Run 重新 acquire 回到带租约的正常运行。acquire 与 renew 两条降级路径共用。
func (l *LeaderElector) probeRecovery(ctx context.Context, cancelTask context.CancelFunc) {
	ticker := time.NewTicker(leaderRecoveryProbeInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			probeCtx, cancelProbe := context.WithTimeout(ctx, 3*time.Second)
			err := l.rdb.Ping(probeCtx).Err()
			cancelProbe()
			if err != nil {
				continue
			}
			l.resetDegraded()
			logrus.Infof("Redis 已恢复，单副本任务 %s 结束降级运行，回到选主", l.name)
			cancelTask()
			return
		}
	}
}

func (l *LeaderElector) acquire(ctx context.Context) bool {
	ok, err := l.rdb.SetNX(ctx, l.key, l.member, l.ttl).Result()
	if err != nil {
		// 与「租约被别人持有」区分开：只有 Redis 错误才计入降级计数
		l.noteRedisError(err)
		l.setHolding(false)
		return false
	}

	l.mu.Lock()
	l.redisErrors = 0
	l.degraded = false
	l.holding = ok
	if ok {
		l.lastRenew = time.Now()
	}
	l.mu.Unlock()

	if ok {
		logrus.Infof("已获得单副本任务租约 %s（ttl=%s）", l.key, l.ttl)
	}
	return ok
}

// renew 周期性续期；Redis 错误按次数累计，达到阈值后降级为继续运行；
// 租约被其它实例接管（ok == 0）时连续两次失败才停任务。
func (l *LeaderElector) renew(ctx context.Context, cancel context.CancelFunc) {
	interval := l.ttl / 3
	if interval <= 0 {
		interval = time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	failures := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// 已降级：本协程不再续期，改由 probeRecovery 负责恢复后取消任务
			if l.isDegraded() {
				return
			}

			renewCtx, cancelRenew := context.WithTimeout(ctx, interval)
			ok, err := leaderRenewScript.
				Run(renewCtx, l.rdb, []string{l.key}, l.member, l.ttl.Milliseconds()).
				Int64()
			cancelRenew()

			if err != nil {
				l.noteRedisError(err)
				// Redis 故障不该让任务停摆：达到阈值后只标记降级，任务继续运行
				if l.markDegraded(err) {
					// 持租约期间降级也要探活：恢复后取消任务 ctx，让 Run 回到选主，
					// 否则本副本永久直跑，Redis 恢复后与抢到过期租约的副本重复执行。
					go l.probeRecovery(ctx, cancel)
				}
				failures = 0
				continue
			}
			if ok == 1 {
				l.mu.Lock()
				l.redisErrors = 0
				l.holding = true
				l.lastRenew = time.Now()
				l.mu.Unlock()
				failures = 0
				continue
			}

			// 租约已被其它实例接管：正常让位
			l.setHolding(false)
			failures++
			if failures < 2 {
				continue
			}
			logrus.Warnf("失去单副本任务租约 %s，停止任务", l.key)
			cancel()
			return
		}
	}
}

func (l *LeaderElector) noteRedisError(err error) {
	l.mu.Lock()
	l.redisErrors++
	count := l.redisErrors
	l.holding = false
	l.mu.Unlock()
	logrus.WithError(err).Warnf("单副本任务 %s 访问 Redis 失败（连续 %d 次）", l.key, count)
}

func (l *LeaderElector) setHolding(holding bool) {
	l.mu.Lock()
	l.holding = holding
	l.mu.Unlock()
}

func (l *LeaderElector) isDegraded() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.degraded
}

// resetDegraded Redis 恢复后清空降级状态，让任务回到正常选主流程
func (l *LeaderElector) resetDegraded() {
	l.mu.Lock()
	l.degraded = false
	l.redisErrors = 0
	l.holding = false
	l.mu.Unlock()
}

// markDegraded 连续 Redis 错误达到阈值时标记降级，返回本次是否刚进入降级
func (l *LeaderElector) markDegraded(err error) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.redisErrors < leaderRedisErrorThreshold || l.degraded {
		return false
	}
	l.degraded = true
	l.holding = false
	logrus.WithError(err).Errorf(
		"Redis 连续 %d 次不可用：单副本任务 %s 降级为直跑（多副本部署可能重复执行）",
		l.redisErrors, l.name,
	)
	return true
}

func (l *LeaderElector) release() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := leaderReleaseScript.Run(ctx, l.rdb, []string{l.key}, l.member).Err(); err != nil {
		logrus.WithError(err).Debugf("release leader lease %s failed", l.key)
	}
}
