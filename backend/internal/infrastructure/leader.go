package infrastructure

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

const (
	// defaultLeaderLeaseTTL 租约有效期：进程挂掉后最多这么久其它副本可以接手
	defaultLeaderLeaseTTL = 30 * time.Second
	// leaderRetryInterval 未抢到 / 失去租约后的重试间隔
	leaderRetryInterval = 10 * time.Second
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
// 重复消耗 GitHub 配额。抢不到租约的实例直接不启动任务，失去租约时任务 ctx 被取消。
type LeaderElector struct {
	rdb    *redis.Client
	key    string
	member string
	ttl    time.Duration
}

// NewLeaderElector 创建选主器；ttl <= 0 时使用默认租约时长
func NewLeaderElector(rdb *redis.Client, name string, ttl time.Duration) *LeaderElector {
	if ttl <= 0 {
		ttl = defaultLeaderLeaseTTL
	}
	host, _ := os.Hostname()
	return &LeaderElector{
		rdb:    rdb,
		key:    "amll-hub:leader:" + name,
		member: fmt.Sprintf("%s-%d-%d", host, os.Getpid(), time.Now().UnixNano()),
		ttl:    ttl,
	}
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

func (l *LeaderElector) acquire(ctx context.Context) bool {
	ok, err := l.rdb.SetNX(ctx, l.key, l.member, l.ttl).Result()
	if err != nil {
		logrus.WithError(err).Warnf("acquire leader lease %s failed", l.key)
		return false
	}
	if ok {
		logrus.Infof("已获得单副本任务租约 %s（ttl=%s）", l.key, l.ttl)
	}
	return ok
}

// renew 周期性续期；连续两次失败（约 2/3 TTL）视为失去租约，取消任务 ctx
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
			renewCtx, cancelRenew := context.WithTimeout(ctx, interval)
			ok, err := leaderRenewScript.
				Run(renewCtx, l.rdb, []string{l.key}, l.member, l.ttl.Milliseconds()).
				Int64()
			cancelRenew()
			if err == nil && ok == 1 {
				failures = 0
				continue
			}
			failures++
			if failures < 2 {
				continue
			}
			logrus.WithError(err).Warnf("失去单副本任务租约 %s，停止任务", l.key)
			cancel()
			return
		}
	}
}

func (l *LeaderElector) release() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := leaderReleaseScript.Run(ctx, l.rdb, []string{l.key}, l.member).Err(); err != nil {
		logrus.WithError(err).Debugf("release leader lease %s failed", l.key)
	}
}
