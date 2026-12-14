-- 审核看板聚合按时间窗口过滤（reviewed_at >= $1），现有复合索引前导列是 submission_id，
-- 这类查询用不上，只能全表扫。审核历史只增不减，补一条按时间排序的索引。
CREATE INDEX IF NOT EXISTS idx_review_history_reviewed
    ON submission_review_history (reviewed_at DESC, reviewer);
