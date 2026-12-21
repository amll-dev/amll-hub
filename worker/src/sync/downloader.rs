use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;

use anyhow::{Context, Result};
use aws_sdk_s3::Client as S3Client;
use bytes::Bytes;
use tokio::sync::Semaphore;

use crate::app::AppState;
use crate::sync::index_parser::IndexEntry;

/// 单个下载任务结果
///
/// `bytes` 用 `bytes::Bytes`（引用计数）而不是 `Vec<u8>`：zip 路径下取切片、clone
/// 给上传、放进 DownloadResult 全是零拷贝，避免「全量解压 + 每任务克隆 + 上传复制」三份并存。
#[derive(Debug)]
pub struct DownloadResult {
    pub raw_lyric_file: String,
    pub bytes: Bytes,
    pub entry: IndexEntry,
}

/// zip 解压后的共享字节池：所有文件内容连续放在 `data` 里，`index` 只存 (offset, len)。
/// 相比 `HashMap<String, Vec<u8>>`，全量只占 1 份内存，取用/上传都是零拷贝切片。
struct ZipBlob {
    data: Bytes,
    index: HashMap<String, (usize, usize)>,
}

/// 等待全部下载任务完成并收集成功结果（panic 的任务仅告警）
async fn collect_download_results(
    handles: Vec<tokio::task::JoinHandle<Option<DownloadResult>>>,
) -> Vec<DownloadResult> {
    let mut out = Vec::new();
    for h in handles {
        match h.await {
            Ok(Some(r)) => out.push(r),
            Ok(None) => {}
            Err(e) => {
                tracing::warn!("download task panicked: {}", e);
            }
        }
    }
    out
}

/// 并发下载所有文件（逐文件下载），并上传到 MinIO
///
/// 返回成功下载的列表，失败项通过 on_failure 回调上报
pub async fn download_and_upload_all(
    app: Arc<AppState>,
    git_ref: &str,
    entries: Vec<IndexEntry>,
    on_progress: impl Fn(usize, usize, &str) + Send + Sync + 'static,
    on_failure: impl Fn(&IndexEntry, anyhow::Error) + Send + Sync + 'static,
) -> Result<Vec<DownloadResult>> {
    let total = entries.len();
    let git_ref = git_ref.to_string();
    let semaphore = Arc::new(Semaphore::new(app.cfg.worker.concurrency));
    let on_progress = Arc::new(on_progress);
    let on_failure = Arc::new(on_failure);
    let http = app.http_client_long.clone();

    let mut handles = Vec::with_capacity(entries.len());
    for (idx, entry) in entries.into_iter().enumerate() {
        let cur = idx + 1;
        let permit = semaphore.clone().acquire_owned().await?;
        let raw = match entry.raw_file() {
            Some(r) => r.to_string(),
            None => continue,
        };
        let app = app.clone();
        let http = http.clone();
        let on_progress = on_progress.clone();
        let on_failure = on_failure.clone();
        let git_ref = git_ref.clone();
        handles.push(tokio::spawn(async move {
            let _permit = permit;
            let url = app
                .cfg
                .github
                .raw_url_at(&git_ref, &format!("raw-lyrics/{}", raw));

            let result =
                download_one(&http, &app.s3, &app.cfg.minio.bucket, &url, &raw, &entry, &app.cfg.github).await;
            match result {
                Ok(b) => {
                    on_progress(cur, total, &raw);
                    Some(DownloadResult {
                        raw_lyric_file: raw,
                        bytes: b,
                        entry,
                    })
                }
                Err(e) => {
                    on_failure(&entry, e);
                    on_progress(cur, total, &raw);
                    None
                }
            }
        }));
    }

    Ok(collect_download_results(handles).await)
}

/// 首次同步路径：从已下载的 raw-lyrics.zip 字节中按文件名匹配 entries，并上传到 MinIO
pub async fn download_and_upload_from_zip(
    app: Arc<AppState>,
    entries: Vec<IndexEntry>,
    zip_bytes: Vec<u8>,
    on_progress: impl Fn(usize, usize, &str) + Send + Sync + 'static,
    on_failure: impl Fn(&IndexEntry, anyhow::Error) + Send + Sync + 'static,
) -> Result<Vec<DownloadResult>> {
    let total = entries.len();

    // 阻塞线程中解压到单个连续字节池：全量只占 1 份内存，
    // 不再为每个文件分配一个 Vec<u8> 常驻，也不再在任务里 clone 出第二份。
    let zip_blob = tokio::task::spawn_blocking(move || -> Result<ZipBlob> {
        let cursor = std::io::Cursor::new(zip_bytes);
        let mut archive = zip::ZipArchive::new(cursor).context("open zip archive")?;
        let mut data: Vec<u8> = Vec::new();
        let mut index = HashMap::new();
        for i in 0..archive.len() {
            let mut file = archive
                .by_index(i)
                .with_context(|| format!("zip entry {}", i))?;
            if file.is_dir() {
                continue;
            }
            let name = file.name().to_string();
            // 取 basename 兼容 zip 内部不同目录结构
            let basename = std::path::Path::new(&name)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            if basename.is_empty() {
                continue;
            }
            let offset = data.len();
            file.read_to_end(&mut data)
                .with_context(|| format!("read zip entry {}", name))?;
            let len = data.len() - offset;
            index.insert(basename, (offset, len));
        }
        Ok(ZipBlob {
            data: Bytes::from(data),
            index,
        })
    })
    .await
    .context("zip extract task")??;

    let zip_blob = Arc::new(zip_blob);
    let semaphore = Arc::new(Semaphore::new(app.cfg.worker.concurrency));
    let on_progress = Arc::new(on_progress);
    let on_failure = Arc::new(on_failure);

    let mut handles = Vec::with_capacity(entries.len());
    for (idx, entry) in entries.into_iter().enumerate() {
        let cur = idx + 1;
        let permit = semaphore.clone().acquire_owned().await?;
        let raw = match entry.raw_file() {
            Some(r) => r.to_string(),
            None => continue,
        };
        let app = app.clone();
        let on_progress = on_progress.clone();
        let on_failure = on_failure.clone();
        let zip_blob = zip_blob.clone();
        handles.push(tokio::spawn(async move {
            let _permit = permit;

            // Bytes::slice 是零拷贝，共享底层字节池
            let bytes = match zip_blob.index.get(&raw) {
                Some(&(offset, len)) => zip_blob.data.slice(offset..offset + len),
                None => {
                    let err = anyhow::anyhow!("file not found in zip: {}", raw);
                    on_failure(&entry, err);
                    on_progress(cur, total, &raw);
                    return None;
                }
            };

            if bytes.is_empty() {
                let err = anyhow::anyhow!("empty file in zip: {}", raw);
                on_failure(&entry, err);
                on_progress(cur, total, &raw);
                return None;
            }

            let key = format!("raw-lyrics/{}", raw);
            // Bytes::clone 是引用计数，零拷贝，不再 copy_from_slice 复制第三份
            match upload_bytes(&app.s3, &app.cfg.minio.bucket, &key, bytes.clone(), "application/xml; charset=utf-8").await {
                Ok(_) => {
                    on_progress(cur, total, &raw);
                    Some(DownloadResult {
                        raw_lyric_file: raw,
                        bytes,
                        entry,
                    })
                }
                Err(e) => {
                    on_failure(&entry, e);
                    on_progress(cur, total, &raw);
                    None
                }
            }
        }));
    }

    Ok(collect_download_results(handles).await)
}

async fn download_one(
    http: &reqwest::Client,
    s3: &S3Client,
    bucket: &str,
    url: &str,
    raw: &str,
    _entry: &IndexEntry,
    github_cfg: &crate::config::GitHubConfig,
) -> Result<Bytes> {
    let vec = crate::sync::github::download_raw_bytes(http, url, github_cfg).await?;

    if vec.is_empty() {
        anyhow::bail!("downloaded file is empty: {}", raw);
    }

    let bytes = Bytes::from(vec);
    let key = format!("raw-lyrics/{}", raw);
    // Bytes::clone 零拷贝
    upload_bytes(s3, bucket, &key, bytes.clone(), "application/xml; charset=utf-8").await?;
    Ok(bytes)
}

/// 上传 ByteStream（Bytes 版，零拷贝）
async fn upload_bytes(
    s3: &S3Client,
    bucket: &str,
    key: &str,
    body: Bytes,
    content_type: &str,
) -> Result<()> {
    s3.put_object()
        .bucket(bucket)
        .key(key)
        .body(body.into())
        .content_type(content_type)
        .send()
        .await
        .with_context(|| format!("上传对象到 MinIO: {}", key))?;
    Ok(())
}

/// 上传对象到 MinIO 指定 key（保留 &[u8] 签名，索引文件 / 迁移路径仍走这里）
pub async fn upload_to_minio(
    s3: &S3Client,
    bucket: &str,
    key: &str,
    bytes: &[u8],
    content_type: &str,
) -> Result<()> {
    upload_bytes(s3, bucket, key, Bytes::copy_from_slice(bytes), content_type).await
}
