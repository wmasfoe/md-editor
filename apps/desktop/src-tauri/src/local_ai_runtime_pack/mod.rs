//! # 本地推理运行时按需组件管理
//!
//! llama.cpp runtime（`llama-server` 与动态库）不再随 App 打包，而是在用户明确确认后
//! 从 `download.jiaqi.im` 下载、验签、校验并安装到 `<app-data>/ai/runtime/`。
//! 详细契约见 `docs/agent/architecture/local_ai_runtime_on_demand.md`。

pub(crate) mod archive;
pub(crate) mod commands;
pub(crate) mod error;
pub(crate) mod http;
pub(crate) mod install;
pub(crate) mod manifest;
pub(crate) mod status;
pub(crate) mod storage;

pub(crate) use commands::{
    cancel_local_ai_runtime_download, check_local_ai_runtime_update, delete_local_ai_runtime,
    download_local_ai_runtime, get_local_ai_runtime_status, LocalAiRuntimePackState,
};
