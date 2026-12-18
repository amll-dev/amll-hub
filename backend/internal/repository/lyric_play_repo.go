package repository

import (
	"context"
	"fmt"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// LyricPlayRepo 歌词播放量数据访问层
type LyricPlayRepo struct {
	db *gorm.DB
}

func NewLyricPlayRepo(db *gorm.DB) *LyricPlayRepo {
	return &LyricPlayRepo{db: db}
}

// LyricPlayDelta 一批待累加的播放量增量（同一 group_id + day 已聚合）
type LyricPlayDelta struct {
	GroupID int64
	Day     string
	Count   int64
}

// LyricPlayRankingRow 排行榜查询结果行（已关联代表歌曲）
type LyricPlayRankingRow struct {
	GroupID               int64                 `gorm:"column:group_id"`
	PlayCount             int64                 `gorm:"column:play_count"`
	SongID                int64                 `gorm:"column:song_id"`
	RawLyricFile          string                `gorm:"column:raw_lyric_file"`
	MusicName             model.JSONStringArray `gorm:"column:music_name"`
	Album                 model.JSONStringArray `gorm:"column:album"`
	TtmlAuthorGithub      string                `gorm:"column:ttml_author_github"`
	TtmlAuthorGithubLogin string                `gorm:"column:ttml_author_github_login"`
	WordCount             int                   `gorm:"column:word_count"`
	LineCount             int                   `gorm:"column:line_count"`
	CommitTimestamp       *int64                `gorm:"column:commit_timestamp"`
}

// LyricPlayCountRow 单文件播放量
type LyricPlayCountRow struct {
	RawLyricFile string `gorm:"column:raw_lyric_file"`
	PlayCount    int64  `gorm:"column:play_count"`
}

// Increment 批量累加播放量：按天表与总表在同一事务内更新。
func (r *LyricPlayRepo) Increment(ctx context.Context, deltas []LyricPlayDelta) error {
	if len(deltas) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		dailyPlaceholders := make([]string, 0, len(deltas))
		dailyArgs := make([]any, 0, len(deltas)*3)
		totalPlaceholders := make([]string, 0, len(deltas))
		totalArgs := make([]any, 0, len(deltas)*2)
		for _, d := range deltas {
			dailyPlaceholders = append(dailyPlaceholders, "(?, ?::date, ?)")
			dailyArgs = append(dailyArgs, d.GroupID, d.Day, d.Count)
			totalPlaceholders = append(totalPlaceholders, "(?, ?, NOW())")
			totalArgs = append(totalArgs, d.GroupID, d.Count)
		}

		dailySQL := `INSERT INTO lyric_play_daily (group_id, day, play_count) VALUES ` +
			strings.Join(dailyPlaceholders, ", ") +
			` ON CONFLICT (group_id, day) DO UPDATE SET play_count = lyric_play_daily.play_count + EXCLUDED.play_count`
		if err := tx.Exec(dailySQL, dailyArgs...).Error; err != nil {
			return fmt.Errorf("upsert lyric_play_daily: %w", err)
		}

		totalSQL := `INSERT INTO lyric_play_totals (group_id, play_count, updated_at) VALUES ` +
			strings.Join(totalPlaceholders, ", ") +
			` ON CONFLICT (group_id) DO UPDATE SET play_count = lyric_play_totals.play_count + EXCLUDED.play_count, updated_at = NOW()`
		if err := tx.Exec(totalSQL, totalArgs...).Error; err != nil {
			return fmt.Errorf("upsert lyric_play_totals: %w", err)
		}
		return nil
	})
}

// GetGroupIDByRawLyricFile 根据歌词文件名解析所属歌曲分组 ID。
// 优先取 song_groups.group_id，尚未分组时退化为 song.id。
func (r *LyricPlayRepo) GetGroupIDByRawLyricFile(ctx context.Context, rawLyricFile string) (int64, error) {
	var groupID int64
	row := r.db.WithContext(ctx).Raw(`
		SELECT COALESCE(sg.group_id, s.id)
		FROM songs s
		LEFT JOIN song_groups sg ON sg.song_id = s.id
		WHERE s.raw_lyric_file = ? AND s.is_deleted = FALSE
		LIMIT 1`, rawLyricFile).Row()
	if err := row.Scan(&groupID); err != nil {
		return 0, err
	}
	if groupID == 0 {
		return 0, gorm.ErrRecordNotFound
	}
	return groupID, nil
}

// GetCountsByRawLyricFiles 批量查询歌词文件对应歌曲的总播放量。
// 同一歌曲分组的多个历史版本共享同一份播放量。
func (r *LyricPlayRepo) GetCountsByRawLyricFiles(ctx context.Context, rawLyricFiles []string) (map[string]int64, error) {
	if len(rawLyricFiles) == 0 {
		return map[string]int64{}, nil
	}
	var rows []LyricPlayCountRow
	err := r.db.WithContext(ctx).
		Table("songs AS s").
		Select("s.raw_lyric_file, COALESCE(t.play_count, 0) AS play_count").
		Joins("LEFT JOIN song_groups sg ON sg.song_id = s.id").
		Joins("LEFT JOIN lyric_play_totals t ON t.group_id = COALESCE(sg.group_id, s.id)").
		Where("s.raw_lyric_file IN ? AND s.is_deleted = FALSE", rawLyricFiles).
		Scan(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("query lyric play counts: %w", err)
	}
	out := make(map[string]int64, len(rows))
	for _, row := range rows {
		out[row.RawLyricFile] = row.PlayCount
	}
	return out, nil
}

const lyricPlayRankingJoins = `
	LEFT JOIN LATERAL (
		SELECT sg.song_id
		FROM song_groups sg
		JOIN songs hs ON hs.id = sg.song_id AND hs.is_deleted = FALSE
		WHERE sg.group_id = r.group_id
		ORDER BY sg.is_head DESC, sg.song_id ASC
		LIMIT 1
	) h ON TRUE
	JOIN songs s ON s.id = COALESCE(h.song_id, r.group_id) AND s.is_deleted = FALSE`

const lyricPlayRankingSelect = `
	SELECT r.group_id, r.plays AS play_count, s.id AS song_id, s.raw_lyric_file,
	       s.music_name, s.album, s.ttml_author_github, s.ttml_author_github_login,
	       s.word_count, s.line_count, s.commit_timestamp`

// GetRanking 查询播放排行榜（仅返回前 100 名）。
// totalPeriod=true 时使用 lyric_play_totals 总榜；否则按 [startDay, endDay] 聚合日表。
// 返回 (前 100 名内命中总数, 当前页行)；offset 超过 100 时直接返回空列表。
func (r *LyricPlayRepo) GetRanking(
	ctx context.Context,
	totalPeriod bool,
	startDay, endDay string,
	limit, offset int,
) (int64, []LyricPlayRankingRow, error) {
	db := r.db.WithContext(ctx)

	var total int64
	if totalPeriod {
		if err := db.Raw(`SELECT COUNT(*) FROM (SELECT 1 FROM lyric_play_totals WHERE play_count > 0 LIMIT 100) x`).
			Scan(&total).Error; err != nil {
			return 0, nil, fmt.Errorf("count lyric play ranking total: %w", err)
		}
		if offset >= 100 || limit <= 0 {
			return total, nil, nil
		}
		query := `WITH ranked AS (
			SELECT group_id, play_count AS plays
			FROM lyric_play_totals
			WHERE play_count > 0
			ORDER BY play_count DESC, group_id ASC
			LIMIT ? OFFSET ?
		)` + lyricPlayRankingSelect + ` FROM ranked r` + lyricPlayRankingJoins +
			` ORDER BY r.plays DESC, r.group_id ASC`
		var rows []LyricPlayRankingRow
		if err := db.Raw(query, limit, offset).Scan(&rows).Error; err != nil {
			return 0, nil, fmt.Errorf("query lyric play total ranking: %w", err)
		}
		return total, rows, nil
	}

	countSQL := `
		SELECT COUNT(*) FROM (
			SELECT 1
			FROM lyric_play_daily
			WHERE day >= ?::date AND day <= ?::date AND play_count > 0
			GROUP BY group_id
			LIMIT 100
		) x`
	if err := db.Raw(countSQL, startDay, endDay).Scan(&total).Error; err != nil {
		return 0, nil, fmt.Errorf("count lyric play ranking: %w", err)
	}
	if offset >= 100 || limit <= 0 {
		return total, nil, nil
	}
	query := `WITH agg AS (
		SELECT group_id, SUM(play_count)::bigint AS plays
		FROM lyric_play_daily
		WHERE day >= ?::date AND day <= ?::date
		GROUP BY group_id
	), ranked AS (
		SELECT group_id, plays
		FROM agg
		ORDER BY plays DESC, group_id ASC
		LIMIT ? OFFSET ?
	)` + lyricPlayRankingSelect + ` FROM ranked r` + lyricPlayRankingJoins +
		` ORDER BY r.plays DESC, r.group_id ASC`
	var rows []LyricPlayRankingRow
	if err := db.Raw(query, startDay, endDay, limit, offset).Scan(&rows).Error; err != nil {
		return 0, nil, fmt.Errorf("query lyric play ranking: %w", err)
	}
	return total, rows, nil
}
