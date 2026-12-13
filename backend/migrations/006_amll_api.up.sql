--  AMLL TTML API 兼容：歌词 ID 由文件名经 FNV-1a 64 位哈希后截断到 53 位
--  （JavaScript 安全整数范围）。算法与上游 amll-dev/amll-ttml-api 的
--  LyricId::from_filename 完全一致，保证同一文件名在本站与官方 API 得到相同 ID。
CREATE OR REPLACE FUNCTION amll_lyric_id(file_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
    hash_value NUMERIC := 14695981039346656037; -- FNV-1a offset basis: 0xcbf29ce484222325
    fnv_prime  CONSTANT NUMERIC := 1099511628211; -- FNV prime: 0x100000001b3
    hash_mod   CONSTANT NUMERIC := 18446744073709551616; -- 2^64
    id_mod     CONSTANT NUMERIC := 9007199254740992; -- 2^53
    raw_bytes  BYTEA;
    i          INT;
    b          INT;
    low        INT;
BEGIN
    IF file_name IS NULL THEN
        RETURN NULL;
    END IF;
    raw_bytes := convert_to(file_name, 'UTF8');
    IF octet_length(raw_bytes) = 0 THEN
        RETURN mod(hash_value, id_mod)::BIGINT;
    END IF;
    -- FNV-1a 每字节：先与低 8 位异或，再乘质数并对 2^64 取模
    FOR i IN 0 .. octet_length(raw_bytes) - 1 LOOP
        b := get_byte(raw_bytes, i);
        low := (mod(hash_value, 256)::INT # b)::INT;
        hash_value := mod((hash_value - mod(hash_value, 256) + low) * fnv_prime, hash_mod);
    END LOOP;
    RETURN mod(hash_value, id_mod)::BIGINT;
END;
$$;

COMMENT ON FUNCTION amll_lyric_id(TEXT)
    IS 'AMLL TTML API 兼容的 53 位歌词 ID：文件名 FNV-1a 64 位哈希后截断';

-- 表达式索引让按歌词 ID 的精确查询走索引，避免全表扫描
CREATE INDEX IF NOT EXISTS idx_songs_lyric_id ON songs (amll_lyric_id(raw_lyric_file));
