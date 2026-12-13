package repository

import (
	"context"
	"errors"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"gorm.io/gorm"
)

// SongRepo 歌曲数据访问层
type SongRepo struct {
	db *gorm.DB
}

func NewSongRepo(db *gorm.DB) *SongRepo {
	return &SongRepo{db: db}
}

// GetByPlatform 通过 folder+filename 查找歌曲
// folder 可能是 raw-lyrics / ncm-lyrics / qq-lyrics / spotify-lyrics / am-lyrics
// - raw-lyrics：直接以 raw_lyric_file 匹配 filename
// - 平台：通过 platform_mappings 查询
func (r *SongRepo) GetByPlatform(ctx context.Context, folder, filename string) (*model.Song, error) {
	switch folder {
	case "raw-lyrics":
		var song model.Song
		if err := r.db.WithContext(ctx).
			Where("raw_lyric_file = ? AND is_deleted = false", filename).
			First(&song).Error; err != nil {
			return nil, err
		}
		return &song, nil
	case "ncm-lyrics", "qq-lyrics", "spotify-lyrics", "am-lyrics":
		platform := pkg.FolderToPlatform(folder)
		var song model.Song
		err := r.db.WithContext(ctx).
			Joins("JOIN platform_mappings ON platform_mappings.song_id = songs.id").
			Where("platform_mappings.platform = ? AND platform_mappings.platform_id = ? AND songs.is_deleted = false", platform, filename).
			// 新旧判定唯一标准：commit_timestamp 降序（从文件名解析的提交时间戳）
			// NULLS LAST 兼容历史数据；无时间戳的旧记录排最后
			Order("songs.commit_timestamp DESC NULLS LAST").
			First(&song).Error
		if err != nil {
			return nil, err
		}
		return &song, nil
	}
	return nil, gorm.ErrRecordNotFound
}

// GetByRawLyricFile 通过 raw_lyric_file 查找歌曲
func (r *SongRepo) GetByRawLyricFile(ctx context.Context, rawFile string) (*model.Song, error) {
	var song model.Song
	if err := r.db.WithContext(ctx).Where("raw_lyric_file = ? AND is_deleted = false", rawFile).First(&song).Error; err != nil {
		return nil, err
	}
	return &song, nil
}

// GetByLyricID 通过 AMLL 53 位歌词 ID（文件名 FNV-1a 哈希，见迁移 006）查找歌曲
func (r *SongRepo) GetByLyricID(ctx context.Context, lyricID int64) (*model.Song, error) {
	var song model.Song
	err := r.db.WithContext(ctx).
		Where("amll_lyric_id(raw_lyric_file) = ? AND is_deleted = false", lyricID).
		Order("commit_timestamp DESC NULLS LAST").
		First(&song).Error
	if err != nil {
		return nil, err
	}
	return &song, nil
}

// GetLatestByPlatformIDs 按平台 ID / ISRC 的 AND 交集查找歌曲，返回最新的一条
func (r *SongRepo) GetLatestByPlatformIDs(
	ctx context.Context,
	pairs []PlatformPair,
	isrcs []string,
) (*model.Song, error) {
	if len(pairs) == 0 && len(isrcs) == 0 {
		return nil, gorm.ErrRecordNotFound
	}

	query := r.db.WithContext(ctx).Model(&model.Song{}).Where("songs.is_deleted = false")
	for _, pair := range pairs {
		query = query.Where(
			"EXISTS (SELECT 1 FROM platform_mappings pm WHERE pm.song_id = songs.id AND pm.platform = ? AND pm.platform_id = ?)",
			pair.Platform, pair.PlatformID,
		)
	}
	for _, isrc := range isrcs {
		query = query.Where("songs.isrc = ?", isrc)
	}

	var song model.Song
	if err := query.Order("songs.commit_timestamp DESC NULLS LAST").First(&song).Error; err != nil {
		return nil, err
	}
	return &song, nil
}

// GetISRCsByRawLyricFiles 批量查询歌词文件的 ISRC，返回 rawLyricFile -> isrc
func (r *SongRepo) GetISRCsByRawLyricFiles(ctx context.Context, rawFiles []string) (map[string]string, error) {
	result := make(map[string]string, len(rawFiles))
	if len(rawFiles) == 0 {
		return result, nil
	}
	var songs []model.Song
	if err := r.db.WithContext(ctx).
		Select("raw_lyric_file", "isrc").
		Where("raw_lyric_file IN ? AND is_deleted = false", rawFiles).
		Find(&songs).Error; err != nil {
		return nil, err
	}
	for _, song := range songs {
		if song.ISRC != "" {
			result[song.RawLyricFile] = song.ISRC
		}
	}
	return result, nil
}

// PlatformPair 平台 + 平台 ID 键
type PlatformPair struct {
	Platform   string
	PlatformID string
}

// FindSongIDsByPlatformPairs 返回任一 (platform, platform_id) 命中的歌曲 ID
func (r *SongRepo) FindSongIDsByPlatformPairs(ctx context.Context, pairs []PlatformPair) ([]int64, error) {
	if len(pairs) == 0 {
		return nil, nil
	}

	// 分批拼接 OR 条件，避免单条 SQL 过长
	const chunkSize = 100
	ids := make(map[int64]struct{})
	for start := 0; start < len(pairs); start += chunkSize {
		end := start + chunkSize
		if end > len(pairs) {
			end = len(pairs)
		}

		var sb strings.Builder
		args := make([]any, 0, (end-start)*2)
		for i, p := range pairs[start:end] {
			if i > 0 {
				sb.WriteString(" OR ")
			}
			sb.WriteString("(platform = ? AND platform_id = ?)")
			args = append(args, p.Platform, p.PlatformID)
		}

		var chunkIDs []int64
		if err := r.db.WithContext(ctx).
			Model(&model.PlatformMapping{}).
			Joins("JOIN songs ON songs.id = platform_mappings.song_id AND songs.is_deleted = false").
			Where(sb.String(), args...).
			Distinct().
			Pluck("platform_mappings.song_id", &chunkIDs).Error; err != nil {
			return nil, err
		}
		for _, id := range chunkIDs {
			ids[id] = struct{}{}
		}
	}

	out := make([]int64, 0, len(ids))
	for id := range ids {
		out = append(out, id)
	}
	return out, nil
}

// GetSongsByIDs 按主键批量查询歌曲
func (r *SongRepo) GetSongsByIDs(ctx context.Context, ids []int64) ([]model.Song, error) {
	songs := make([]model.Song, 0, len(ids))
	if len(ids) == 0 {
		return songs, nil
	}
	if err := r.db.WithContext(ctx).Where("id IN ? AND is_deleted = false", ids).Find(&songs).Error; err != nil {
		return nil, err
	}
	return songs, nil
}

// BatchGetByPlatform 批量查询：返回 platform_id -> Song
func (r *SongRepo) BatchGetByPlatform(ctx context.Context, platform string, ids []string) (map[string]*model.Song, error) {
	if len(ids) == 0 {
		return map[string]*model.Song{}, nil
	}
	type row struct {
		PlatformID string
		model.Song
	}
	var rows []row
	err := r.db.WithContext(ctx).
		Table("songs").
		Select("platform_mappings.platform_id AS platform_id, songs.*").
		Joins("JOIN platform_mappings ON platform_mappings.song_id = songs.id").
		Where("platform_mappings.platform = ? AND platform_mappings.platform_id IN ? AND songs.is_deleted = false", platform, ids).
		// 新旧判定唯一标准：commit_timestamp 降序
		Order("songs.commit_timestamp DESC NULLS LAST").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}

	// 每个 platform_id 仅保留最新一条（已按时间倒序排列，第一条即为最新版本）
	result := make(map[string]*model.Song, len(rows))
	for i := range rows {
		if _, exists := result[rows[i].PlatformID]; !exists {
			s := rows[i].Song
			result[rows[i].PlatformID] = &s
		}
	}
	return result, nil
}

// GetArtistsBySongID 查询歌曲的艺术家列表
func (r *SongRepo) GetArtistsBySongID(ctx context.Context, songID int64) ([]model.Artist, error) {
	var artists []model.Artist
	err := r.db.WithContext(ctx).
		Joins("JOIN song_artists ON song_artists.artist_id = artists.id").
		Where("song_artists.song_id = ?", songID).
		Find(&artists).Error
	return artists, err
}

// GetPlatformMappingsBySongID 查询歌曲的平台映射
func (r *SongRepo) GetPlatformMappingsBySongID(ctx context.Context, songID int64) ([]model.PlatformMapping, error) {
	var pms []model.PlatformMapping
	err := r.db.WithContext(ctx).Where("song_id = ?", songID).Find(&pms).Error
	return pms, err
}

// GetArtistsBySongIDs 批量查询多首歌曲的艺术家列表，返回 songID -> artists 映射
func (r *SongRepo) GetArtistsBySongIDs(ctx context.Context, songIDs []int64) (map[int64][]model.Artist, error) {
	if len(songIDs) == 0 {
		return map[int64][]model.Artist{}, nil
	}
	type row struct {
		SongID int64
		model.Artist
	}
	var rows []row
	err := r.db.WithContext(ctx).
		Table("artists").
		Select("song_artists.song_id AS song_id, artists.*").
		Joins("JOIN song_artists ON song_artists.artist_id = artists.id").
		Where("song_artists.song_id IN ?", songIDs).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	result := make(map[int64][]model.Artist, len(songIDs))
	for i := range rows {
		result[rows[i].SongID] = append(result[rows[i].SongID], rows[i].Artist)
	}
	return result, nil
}

// GetPlatformMappingsBySongIDs 批量查询多首歌曲的平台映射，返回 songID -> platform_mappings 映射
func (r *SongRepo) GetPlatformMappingsBySongIDs(ctx context.Context, songIDs []int64) (map[int64][]model.PlatformMapping, error) {
	if len(songIDs) == 0 {
		return map[int64][]model.PlatformMapping{}, nil
	}
	var pms []model.PlatformMapping
	err := r.db.WithContext(ctx).Where("song_id IN ?", songIDs).Find(&pms).Error
	if err != nil {
		return nil, err
	}
	result := make(map[int64][]model.PlatformMapping, len(songIDs))
	for i := range pms {
		result[pms[i].SongID] = append(result[pms[i].SongID], pms[i])
	}
	return result, nil
}

// CountSongs 歌曲总数
func (r *SongRepo) CountSongs(ctx context.Context) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).Model(&model.Song{}).Where("is_deleted = false").Count(&count).Error
	return count, err
}

// SumWords 总字数
func (r *SongRepo) SumWords(ctx context.Context) (int64, error) {
	var sum int64
	err := r.db.WithContext(ctx).
		Model(&model.Song{}).
		Where("is_deleted = false").
		Select("COALESCE(SUM(word_count), 0)").
		Scan(&sum).Error
	return sum, err
}

// SumLines 总行数
func (r *SongRepo) SumLines(ctx context.Context) (int64, error) {
	var sum int64
	err := r.db.WithContext(ctx).
		Model(&model.Song{}).
		Where("is_deleted = false").
		Select("COALESCE(SUM(line_count), 0)").
		Scan(&sum).Error
	return sum, err
}

// CountAlbums 相异专辑数（基于 JSONB 数组展开）
func (r *SongRepo) CountAlbums(ctx context.Context) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).
		Raw(`SELECT COUNT(DISTINCT elem) FROM songs, jsonb_array_elements_text(album) AS elem WHERE elem <> '' AND songs.is_deleted = false`).
		Scan(&count).Error
	return count, err
}

// PlatformDistribution 各平台歌曲数（按平台 ID 去重，历史版本共享 ID 只算一次）
func (r *SongRepo) PlatformDistribution(ctx context.Context) (map[string]int64, error) {
	type row struct {
		Platform string
		Count    int64
	}
	var rows []row
	err := r.db.WithContext(ctx).
		Table("platform_mappings").
		Joins("JOIN songs ON songs.id = platform_mappings.song_id AND songs.is_deleted = false").
		Select("platform_mappings.platform, COUNT(DISTINCT platform_mappings.platform_id) AS count").
		Group("platform_mappings.platform").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	m := make(map[string]int64, len(rows))
	for i := range rows {
		m[rows[i].Platform] = rows[i].Count
	}
	return m, nil
}

// ErrSongNotFound 歌曲未找到
var ErrSongNotFound = errors.New("song not found")
