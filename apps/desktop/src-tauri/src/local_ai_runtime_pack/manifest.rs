//! # 本地推理运行时清单与签名校验
//!
//! 与发布/分发侧冻结的契约：
//! 1. 清单 URL 与签名 URL 固定在 `https://download.jiaqi.im/inkpoint/ai/runtime/`；
//! 2. `manifest.json` 为 UTF-8 JSON，`schemaVersion` 当前只支持 1；
//! 3. `manifest.json.sig` 是 Tauri CLI `tauri signer sign` 产出的签名内容，
//!    公钥来自 `tauri.conf.json` 的 `plugins.updater.pubkey`（由 build.rs 注入）；
//! 4. 归档 URL 必须与 `.../<runtimeVersion>/<archive>` 精确匹配，只允许同源 HTTPS。

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use url::Url;

use super::error::LocalAiRuntimeError;

pub(crate) const RUNTIME_MANIFEST_URL: &str =
    "https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json";
pub(crate) const RUNTIME_SIGNATURE_URL: &str =
    "https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig";
pub(crate) const RUNTIME_DOWNLOAD_BASE_URL: &str = "https://download.jiaqi.im/inkpoint/ai/runtime";
pub(crate) const RUNTIME_DOWNLOAD_HOST: &str = "download.jiaqi.im";

pub(crate) const SUPPORTED_MANIFEST_SCHEMA_VERSION: u32 = 1;
pub(crate) const SUPPORTED_CLI_CONTRACT_VERSION: u32 = 1;

pub(crate) const MAX_REDIRECTS: usize = 5;
pub(crate) const MAX_MANIFEST_BYTES: usize = 256 * 1024;
pub(crate) const MAX_SIGNATURE_BYTES: usize = 16 * 1024;
pub(crate) const MAX_RUNTIME_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_EXTRACTED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const MAX_RUNTIME_FILES: usize = 256;

/// 与 Tauri updater 共用的 minisign 公钥（build.rs 从 tauri.conf.json 注入）。
pub(crate) const EMBEDDED_UPDATER_PUBKEY: &str = env!("INKPOINT_UPDATER_PUBKEY");

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeFileEntry {
    pub(crate) path: String,
    pub(crate) size_bytes: u64,
    pub(crate) sha256: String,
    #[serde(default)]
    pub(crate) executable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimePlatformEntry {
    pub(crate) archive: String,
    pub(crate) url: String,
    pub(crate) size_bytes: u64,
    pub(crate) sha256: String,
    pub(crate) files: Vec<RuntimeFileEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeManifest {
    pub(crate) schema_version: u32,
    pub(crate) runtime_version: String,
    pub(crate) llama_cpp_tag: String,
    pub(crate) cli_contract_version: u32,
    pub(crate) platforms: BTreeMap<String, RuntimePlatformEntry>,
}

/// 当前编译目标对应的平台 key；不在支持列表内时返回 `None`。
pub(crate) fn current_platform_key() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("macos-aarch64"),
        ("linux", "x86_64") => Some("linux-x86_64"),
        ("linux", "aarch64") => Some("linux-aarch64"),
        ("windows", "x86_64") => Some("windows-x86_64"),
        _ => None,
    }
}

/// 归档内文件名/清单 `files[].path`：必须是归档根目录下的单个普通文件名。
pub(crate) fn is_safe_root_file_name(value: &str) -> bool {
    if value.is_empty() || value.len() > 128 {
        return false;
    }
    if value == "." || value == ".." {
        return false;
    }
    if value.contains('/') || value.contains('\\') || value.contains('\0') {
        return false;
    }
    value.chars().all(|character| character.is_ascii_graphic())
}

/// `runtimeVersion` 会用作目录名与 URL 路径段，限制为安全 ASCII 片段。
pub(crate) fn is_safe_runtime_version(value: &str) -> bool {
    if value.is_empty() || value.len() > 128 || value == "." || value == ".." {
        return false;
    }
    value
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn is_valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|character| character.is_ascii_hexdigit())
}

/// 解析并校验清单结构（不含签名；签名必须在解析之前校验）。
pub(crate) fn parse_manifest_bytes(bytes: &[u8]) -> Result<RuntimeManifest, LocalAiRuntimeError> {
    let manifest = serde_json::from_slice::<RuntimeManifest>(bytes).map_err(|error| {
        LocalAiRuntimeError::manifest_invalid(format!("无法解析清单 JSON：{error}"))
    })?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

/// 校验清单字段契约：schema 版本、版本号、平台归档 URL 白名单、文件清单与体积限制。
pub(crate) fn validate_manifest(manifest: &RuntimeManifest) -> Result<(), LocalAiRuntimeError> {
    if manifest.schema_version != SUPPORTED_MANIFEST_SCHEMA_VERSION {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "不支持的清单 schemaVersion {}",
            manifest.schema_version
        )));
    }
    if !is_safe_runtime_version(&manifest.runtime_version) {
        return Err(LocalAiRuntimeError::manifest_invalid(
            "清单 runtimeVersion 非法",
        ));
    }
    if manifest.llama_cpp_tag.trim().is_empty() {
        return Err(LocalAiRuntimeError::manifest_invalid(
            "清单缺少 llamaCppTag",
        ));
    }
    if manifest.platforms.is_empty() {
        return Err(LocalAiRuntimeError::manifest_invalid("清单缺少平台条目"));
    }

    for (platform_key, entry) in &manifest.platforms {
        validate_platform_entry(&manifest.runtime_version, platform_key, entry)?;
    }
    Ok(())
}

fn validate_platform_entry(
    runtime_version: &str,
    platform_key: &str,
    entry: &RuntimePlatformEntry,
) -> Result<(), LocalAiRuntimeError> {
    if !is_safe_root_file_name(&entry.archive) {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "平台 {platform_key} 的 archive 非法"
        )));
    }
    if entry.size_bytes == 0 || entry.size_bytes > MAX_RUNTIME_ARCHIVE_BYTES {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "平台 {platform_key} 的归档体积非法"
        )));
    }
    if !is_valid_sha256(&entry.sha256) {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "平台 {platform_key} 的归档 sha256 非法"
        )));
    }
    validate_archive_url(runtime_version, &entry.archive, &entry.url)?;
    if entry.files.is_empty() || entry.files.len() > MAX_RUNTIME_FILES {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "平台 {platform_key} 的文件清单为空或过多"
        )));
    }

    let mut seen = HashSet::new();
    let mut total_bytes: u64 = 0;
    for file in &entry.files {
        if !is_safe_root_file_name(&file.path) {
            return Err(LocalAiRuntimeError::manifest_invalid(format!(
                "平台 {platform_key} 的文件路径非法：{}",
                file.path
            )));
        }
        if !seen.insert(file.path.as_str()) {
            return Err(LocalAiRuntimeError::manifest_invalid(format!(
                "平台 {platform_key} 的文件清单重复：{}",
                file.path
            )));
        }
        if !is_valid_sha256(&file.sha256) {
            return Err(LocalAiRuntimeError::manifest_invalid(format!(
                "平台 {platform_key} 的文件 {} sha256 非法",
                file.path
            )));
        }
        total_bytes = total_bytes
            .checked_add(file.size_bytes)
            .ok_or_else(|| LocalAiRuntimeError::manifest_invalid("文件清单体积溢出"))?;
        if total_bytes > MAX_EXTRACTED_BYTES {
            return Err(LocalAiRuntimeError::manifest_invalid(format!(
                "平台 {platform_key} 的归档解压体积超出上限"
            )));
        }
    }
    Ok(())
}

/// 校验归档 URL 必须精确等于 `https://download.jiaqi.im/inkpoint/ai/runtime/<runtimeVersion>/<archive>`。
pub(crate) fn validate_archive_url(
    runtime_version: &str,
    archive: &str,
    url: &str,
) -> Result<(), LocalAiRuntimeError> {
    if !is_safe_runtime_version(runtime_version) || !is_safe_root_file_name(archive) {
        return Err(LocalAiRuntimeError::manifest_invalid(
            "清单版本号或归档名非法",
        ));
    }
    let expected = format!("{RUNTIME_DOWNLOAD_BASE_URL}/{runtime_version}/{archive}");
    if url != expected {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "归档 URL 不在允许列表中：{url}"
        )));
    }
    if parse_allowed_runtime_url(url).is_none() {
        return Err(LocalAiRuntimeError::manifest_invalid(format!(
            "归档 URL 不在允许的 HTTPS 来源：{url}"
        )));
    }
    Ok(())
}

/// 仅允许 `https://download.jiaqi.im`，且不允许携带凭据或自定义端口。
pub(crate) fn is_allowed_runtime_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some(RUNTIME_DOWNLOAD_HOST)
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
}

/// 解析并验证允许访问的运行时 URL，拒绝 http、其他域名、非 443 端口与凭据。
pub(crate) fn parse_allowed_runtime_url(value: &str) -> Option<Url> {
    let parsed = Url::parse(value).ok()?;
    if is_allowed_runtime_origin(&parsed) {
        Some(parsed)
    } else {
        None
    }
}

/// 重定向策略（纯函数，便于单测）：最多跟随 [`MAX_REDIRECTS`] 次，且目标必须同源 HTTPS。
pub(crate) fn should_follow_redirect(previous_redirects: usize, target_url: &str) -> bool {
    previous_redirects < MAX_REDIRECTS && parse_allowed_runtime_url(target_url).is_some()
}

/// 校验清单的 `cliContractVersion` 是否为当前支持的契约版本。
/// 不等于 1 时不提供安装/更新，状态显示不兼容。
pub(crate) fn ensure_supported_cli_contract(
    manifest: &RuntimeManifest,
) -> Result<(), LocalAiRuntimeError> {
    if manifest.cli_contract_version != SUPPORTED_CLI_CONTRACT_VERSION {
        return Err(LocalAiRuntimeError::incompatible(format!(
            "本地推理运行时契约版本 {} 与当前应用不兼容。",
            manifest.cli_contract_version
        )));
    }
    Ok(())
}

/// 完全对齐 tauri-plugin-updater 的 `verify_signature` 逻辑：
/// base64 decode pubkey -> `PublicKey::decode`；base64 decode sig -> `Signature::decode`；
/// `public_key.verify(manifest_bytes, &signature, true)`。
pub(crate) fn verify_manifest_signature(
    manifest_bytes: &[u8],
    signature_content: &str,
    updater_pubkey: &str,
) -> Result<(), LocalAiRuntimeError> {
    use base64::Engine as _;

    let decode_utf8 = |value: &str, label: &str| -> Result<String, LocalAiRuntimeError> {
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(value.trim())
            .map_err(|error| {
                LocalAiRuntimeError::signature_invalid(format!(
                    "清单签名{label} base64 解码失败：{error}"
                ))
            })?;
        String::from_utf8(decoded).map_err(|_| {
            LocalAiRuntimeError::signature_invalid(format!("清单签名{label}不是有效 UTF-8。"))
        })
    };

    let pubkey_decoded = decode_utf8(updater_pubkey, "公钥")?;
    let public_key = minisign_verify::PublicKey::decode(&pubkey_decoded).map_err(|error| {
        LocalAiRuntimeError::signature_invalid(format!("无法解析 minisign 公钥：{error}"))
    })?;
    let signature_decoded = decode_utf8(signature_content, "内容")?;
    let signature = minisign_verify::Signature::decode(&signature_decoded).map_err(|error| {
        LocalAiRuntimeError::signature_invalid(format!("无法解析 minisign 签名：{error}"))
    })?;
    public_key
        .verify(manifest_bytes, &signature, true)
        .map_err(|error| {
            LocalAiRuntimeError::signature_invalid(format!("清单签名校验失败：{error}"))
        })?;
    Ok(())
}

/// 先验签再解析：验签失败绝不信任清单内容。
pub(crate) fn verify_and_parse_manifest(
    manifest_bytes: &[u8],
    signature_content: &str,
    updater_pubkey: &str,
) -> Result<RuntimeManifest, LocalAiRuntimeError> {
    verify_manifest_signature(manifest_bytes, signature_content, updater_pubkey)?;
    parse_manifest_bytes(manifest_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_key_matches_supported_targets_only() {
        let key = current_platform_key();
        if let Some(key) = key {
            assert!([
                "macos-aarch64",
                "linux-x86_64",
                "linux-aarch64",
                "windows-x86_64"
            ]
            .contains(&key));
        }
    }

    #[test]
    fn rejects_unsafe_root_file_names_and_runtime_versions() {
        for value in ["", ".", "..", "../a", "a/b", "a\\b", "a\0b", " nested"] {
            assert!(!is_safe_root_file_name(value), "{value:?} 应被拒绝");
        }
        assert!(is_safe_root_file_name("libllama.0.dylib"));
        for value in ["", ".", "..", "a/b", "a\\b", "版本"] {
            assert!(!is_safe_runtime_version(value), "{value:?} 应被拒绝");
        }
        assert!(is_safe_runtime_version("llama-b9789-r1"));
    }

    #[test]
    fn archive_url_allowlist_requires_exact_expected_url() {
        let valid = "https://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz";
        assert!(validate_archive_url(
            "llama-b9789-r1",
            "llama-b9789-r1-macos-aarch64.tar.gz",
            valid
        )
        .is_ok());

        for invalid in [
            "http://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
            "https://evil.example/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
            "https://download.jiaqi.im.evil.example/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
            "https://download.jiaqi.im:8443/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
            "https://user:pass@download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
            "https://download.jiaqi.im/inkpoint/ai/runtime/other/llama-b9789-r1-macos-aarch64.tar.gz",
        ] {
            assert!(
                validate_archive_url(
                    "llama-b9789-r1",
                    "llama-b9789-r1-macos-aarch64.tar.gz",
                    invalid
                )
                .is_err(),
                "{invalid} 应被拒绝"
            );
        }
    }

    #[test]
    fn redirect_policy_only_follows_same_origin_https_and_limits_count() {
        assert!(should_follow_redirect(0, RUNTIME_MANIFEST_URL));
        assert!(should_follow_redirect(
            MAX_REDIRECTS - 1,
            "https://download.jiaqi.im/inkpoint/ai/runtime/other"
        ));
        assert!(!should_follow_redirect(MAX_REDIRECTS, RUNTIME_MANIFEST_URL));
        assert!(!should_follow_redirect(
            0,
            "http://download.jiaqi.im/inkpoint/ai/runtime/manifest.json"
        ));
        assert!(!should_follow_redirect(
            0,
            "https://evil.example/inkpoint/ai/runtime/manifest.json"
        ));
        assert!(!should_follow_redirect(
            0,
            "https://download.jiaqi.im.evil.example/manifest.json"
        ));
    }

    #[test]
    fn rejects_unsupported_schema_version_and_invalid_files() {
        let manifest = sample_manifest_json();
        let mut value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        value["schemaVersion"] = serde_json::json!(2);
        let bytes = serde_json::to_vec(&value).unwrap();
        let error = parse_manifest_bytes(&bytes).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::ManifestInvalid
        );

        let mut value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        value["platforms"]["macos-aarch64"]["files"][0]["path"] =
            serde_json::json!("../llama-server");
        let bytes = serde_json::to_vec(&value).unwrap();
        assert!(parse_manifest_bytes(&bytes).is_err());

        let mut value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        value["platforms"]["macos-aarch64"]["url"] = serde_json::json!(
            "https://evil.example/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz"
        );
        let bytes = serde_json::to_vec(&value).unwrap();
        assert!(parse_manifest_bytes(&bytes).is_err());
    }

    #[test]
    fn rejects_unsupported_cli_contract_version() {
        let mut manifest: RuntimeManifest = serde_json::from_str(&sample_manifest_json()).unwrap();
        manifest.cli_contract_version = 2;
        let error = ensure_supported_cli_contract(&manifest).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::Incompatible
        );
        manifest.cli_contract_version = SUPPORTED_CLI_CONTRACT_VERSION;
        assert!(ensure_supported_cli_contract(&manifest).is_ok());
    }

    fn sample_manifest_json() -> String {
        serde_json::json!({
            "schemaVersion": 1,
            "runtimeVersion": "llama-b9789-r1",
            "llamaCppTag": "b9789",
            "cliContractVersion": 1,
            "platforms": {
                "macos-aarch64": {
                    "archive": "llama-b9789-r1-macos-aarch64.tar.gz",
                    "url": "https://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
                    "sizeBytes": 1024,
                    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "files": [
                        {
                            "path": "llama-server",
                            "sizeBytes": 512,
                            "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                            "executable": true
                        }
                    ]
                }
            }
        })
        .to_string()
    }

    // 测试用 minisign 密钥/签名对由固定测试夹具提供，见 `tests.rs` 的验签用例。
    #[test]
    fn verifies_valid_signature_and_rejects_tampered_manifest() {
        let fixtures = include_str!("fixtures/manifest_signature.json");
        let fixtures: serde_json::Value = serde_json::from_str(fixtures).unwrap();
        let manifest = fixtures["manifest"].as_str().unwrap();
        let pubkey = fixtures["pubkey"].as_str().unwrap();
        let signature = fixtures["signature"].as_str().unwrap();

        let parsed = verify_and_parse_manifest(manifest.as_bytes(), signature, pubkey).unwrap();
        assert_eq!(parsed.runtime_version, "llama-b9789-r1");
        assert_eq!(parsed.cli_contract_version, 1);

        let tampered = manifest.replace("llama-b9789-r1", "llama-b9789-r2");
        let error = verify_and_parse_manifest(tampered.as_bytes(), signature, pubkey).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::SignatureInvalid
        );

        // 有效但用途不匹配的公钥不能通过验签。
        let wrong_pubkey = fixtures["wrongPubkey"].as_str().unwrap();
        let error =
            verify_and_parse_manifest(manifest.as_bytes(), signature, wrong_pubkey).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::SignatureInvalid
        );
    }
}
