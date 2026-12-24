/**
 * @file operation-sounds.ts
 * @description
 * 跨 Desktop / Web / uTools 共用的「操作音效」小型非阻塞播放器。
 *
 * 设计边界：
 * - 只消费本地静态 WAV（`assets/*.wav` 由 Vite 以相对资源地址产出），不联网、不 eval 字符串、无外部依赖；
 * - 使用单个 `HTMLAudioElement`，沿用页面 60% 试听增益（`OPERATION_SOUND_GAIN`），
 *   不改动 PCM 里的原始音色与相对音量；
 * - 只在 `setEnabled(true)` 且实际动作调用 `play()` 时按需创建音频与加载文件，
 *   不在冷启动、设置同步、恢复或打开设置时预热/解锁；
 * - 播放失败、被浏览器限制、加载延迟或环境不支持都静默降级：不抛错、不排队、不阻塞编辑；
 * - `setEnabled(false)` / `setSuspended(true)` 立即停止尾音并丢弃待播，恢复后不补播；
 * - 相同 `actionId` 只允许播放一次，供 AI 开启光晕等已有动作 ID 去重。
 */

export const OPERATION_SOUND_GAIN = 0.6;

/** 三条原声：Key soft / Snap in place / Soft thump（文件名与来源见 assets/README.md）。 */
export type OperationSoundCue = "key-soft" | "snap-in-place" | "soft-thump";

const CUE_URLS: Readonly<Record<OperationSoundCue, string>> = Object.freeze({
  "key-soft": new URL("./assets/key-soft.wav", import.meta.url).href,
  "snap-in-place": new URL("./assets/snap-in-place.wav", import.meta.url).href,
  "soft-thump": new URL("./assets/soft-thump.wav", import.meta.url).href,
});

/** 可通过动作 ID 去重的最小容量（足够覆盖一次用户操作内的重复回调）。 */
const MAX_RECENT_ACTION_IDS = 64;

/** 便于单测替换的最小音频元素契约（真实环境由 `new Audio()` 满足）。 */
export interface OperationSoundAudio {
  src: string;
  volume: number;
  currentTime: number;
  readonly readyState?: number;
  readonly ended?: boolean;
  addEventListener(type: "ended" | "error", listener: (event: Event) => void): void;
  removeEventListener(type: "ended" | "error", listener: (event: Event) => void): void;
  play(): Promise<void> | void;
  pause(): void;
  load?(): void;
  removeAttribute?(name: string): void;
}

export interface OperationSoundEngineDeps {
  /** 测试替身：返回 null 表示当前环境没有可用音频输出。 */
  readonly createAudio?: () => OperationSoundAudio | null;
  readonly resolveCueUrl?: (cue: OperationSoundCue) => string;
}

export interface OperationSoundPlayOptions {
  /**
   * 已有动作 ID（例如 AI 开启光晕的 trigger id）。
   * 同一个 ID 重复调用时只播一次；不传则每次调用都视为一次真实成功动作。
   */
  readonly actionId?: string;
}

export interface OperationSoundEngine {
  /** 同步设置开关；关闭时立即停尾音并清空待播/在途加载。 */
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  /** 听写跨窗静音；静音期间所有播放请求直接丢弃，恢复后不补播。 */
  setSuspended: (suspended: boolean) => void;
  isSuspended: () => boolean;
  /** 尝试播放一条提示音；返回是否真正调用了播放（不代表浏览器已解码成功）。 */
  play: (cue: OperationSoundCue, options?: OperationSoundPlayOptions) => boolean;
  /** 停止当前提示音并清空待播。 */
  stop: () => void;
}

function createDefaultAudio(): OperationSoundAudio | null {
  if (typeof Audio === "undefined") return null;
  try {
    const audio = new Audio();
    // 仅在首次真实播放时创建；预加载属性只是元素配置，不会主动创建或联网。
    audio.preload = "auto";
    return audio;
  } catch {
    return null;
  }
}

/**
 * 创建可独立测试的播放器实例。
 *
 * 模块底部另有一个单例供三个客户端共用；组件/单测需要隔离时用本工厂。
 */
export function createOperationSoundEngine(
  deps: OperationSoundEngineDeps = {},
): OperationSoundEngine {
  const createAudio = deps.createAudio ?? createDefaultAudio;
  const resolveCueUrl = deps.resolveCueUrl ?? ((cue: OperationSoundCue) => CUE_URLS[cue]);

  let enabled = false;
  let suspended = false;
  let audio: OperationSoundAudio | null = null;
  let loadedCue: OperationSoundCue | null = null;
  let loadedUrl: string | null = null;
  let playSequence = 0;
  let cleanupListeners: (() => void) | null = null;
  const recentActionIds = new Set<string>();

  const rememberActionId = (actionId: string): boolean => {
    if (recentActionIds.has(actionId)) return false;
    recentActionIds.add(actionId);
    if (recentActionIds.size > MAX_RECENT_ACTION_IDS) {
      const oldest = recentActionIds.values().next().value;
      if (typeof oldest === "string") recentActionIds.delete(oldest);
    }
    return true;
  };

  const clearSource = (target: OperationSoundAudio): void => {
    try {
      target.removeAttribute?.("src");
      target.load?.();
    } catch {
      // 资源清理失败不影响编辑或后续尝试。
    }
    loadedCue = null;
    loadedUrl = null;
  };

  const halt = (dropSource: boolean): void => {
    // 递增序号让旧 play() 的迟到 reject / ended 回调全部失效，杜绝补播。
    playSequence += 1;
    const target = audio;
    if (!target) return;
    cleanupListeners?.();
    cleanupListeners = null;
    try {
      target.pause();
    } catch {
      // 忽略音频元素实现差异。
    }
    try {
      target.currentTime = 0;
    } catch {
      // 尚未加载元数据时 currentTime 赋值可能抛错。
    }
    if (dropSource) clearSource(target);
  };

  const ensureAudio = (): OperationSoundAudio | null => {
    if (audio) return audio;
    try {
      audio = createAudio();
    } catch {
      audio = null;
    }
    return audio;
  };

  return {
    setEnabled(nextEnabled) {
      enabled = nextEnabled === true;
      if (!enabled) {
        // 关闭即停余音、清空待播：即使此刻已经是关闭态也执行一次清理，避免残留尾音。
        halt(true);
      }
    },
    isEnabled() {
      return enabled;
    },
    setSuspended(nextSuspended) {
      suspended = nextSuspended === true;
      if (suspended) {
        // 听写开始前/期间不保留余音与待播；结束后不补播。
        halt(true);
      }
    },
    isSuspended() {
      return suspended;
    },
    play(cue, options) {
      if (!enabled || suspended) return false;
      const actionId = options?.actionId;
      if (actionId !== undefined && !rememberActionId(actionId)) return false;
      const target = ensureAudio();
      if (!target) return false;
      const url = resolveCueUrl(cue);
      const token = (playSequence += 1);
      try {
        if (loadedCue !== cue || loadedUrl !== url) {
          // 切换音效前先停掉当前尾音，避免新提示音叠在旧尾音上。
          cleanupListeners?.();
          cleanupListeners = null;
          try {
            target.pause();
          } catch {
            // 首次尚未加载时 pause 可能抛错。
          }
          target.src = url;
          loadedCue = cue;
          loadedUrl = url;
          try {
            target.currentTime = 0;
          } catch {
            // 新源尚未就绪时忽略。
          }
          target.load?.();
        } else {
          const endedBeforeReplay = target.ended === true;
          if ((target.readyState ?? 0) > 0 || endedBeforeReplay) {
            try {
              target.currentTime = 0;
            } catch {
              // 尚未加载元数据时忽略。
            }
          }
          if (endedBeforeReplay) {
            // WebKitGTK 偶发在 ended 后仅改 currentTime 再 play() 不真正重播
            // （无 playing/ended）；显式重置媒体管线让下一次播放从头开始。
            target.load?.();
          }
        }
        target.volume = OPERATION_SOUND_GAIN;
        cleanupListeners?.();
        const onEnded = () => {
          if (token === playSequence) cleanupListeners?.();
        };
        const onError = () => {
          if (token !== playSequence) return;
          // 资源加载失败时忘掉已加载源，下一次真实动作可重新尝试加载。
          loadedCue = null;
          loadedUrl = null;
          cleanupListeners?.();
        };
        target.addEventListener("ended", onEnded);
        target.addEventListener("error", onError);
        cleanupListeners = () => {
          target.removeEventListener("ended", onEnded);
          target.removeEventListener("error", onError);
        };
        const result = target.play();
        if (result && typeof result.then === "function") {
          void result.then(undefined, () => {
            // 自动播放限制、加载中断、音频不可用一律静默；不重试、不排队。
          });
        }
        return true;
      } catch {
        // 播放受限或环境不支持：不抛穿点击/键盘处理，不妨碍编辑。
        return false;
      }
    },
    stop() {
      halt(true);
    },
  };
}

const defaultEngine = createOperationSoundEngine();

/** 同步「操作音效」开关；由各端设置同步/预览统一调用。 */
export function setOperationSoundEnabled(enabled: boolean): void {
  defaultEngine.setEnabled(enabled);
}

export function isOperationSoundEnabled(): boolean {
  return defaultEngine.isEnabled();
}

/** 听写静音门：开始收音前到麦克风真正停止前跨窗调用。 */
export function setOperationSoundsSuspended(suspended: boolean): void {
  defaultEngine.setSuspended(suspended);
}

export function isOperationSoundsSuspended(): boolean {
  return defaultEngine.isSuspended();
}

/** 唯一播放入口：仅在真实成功动作的实际负责入口调用。 */
export function playOperationSound(
  cue: OperationSoundCue,
  options?: OperationSoundPlayOptions,
): boolean {
  return defaultEngine.play(cue, options);
}

/** 立即停止余音并清空待播（设置关闭 / 听写开始 / 窗口卸载）。 */
export function stopOperationSounds(): void {
  defaultEngine.stop();
}

/**
 * 编辑器「AI 建议真正落地」成功回调的统一音效分流。
 *
 * - 续写（插入到光标处，`from === to`，无 fix/style 种类）→ Key soft；
 * - 修复/改写（替换原文区间，或带 fix/style 种类）→ Snap in place。
 * 只应在事务确认 `docChanged` 后调用；撤销/重做、预览、无变化与拒绝不会进入这里。
 */
export function resolveOperationSoundCueForAiSuggestion(event: {
  readonly from: number;
  readonly to: number;
  readonly kind?: "fix" | "style";
}): "key-soft" | "snap-in-place" {
  const isFix = event.kind === "fix" || event.kind === "style" || event.to > event.from;
  return isFix ? "snap-in-place" : "key-soft";
}

export function playOperationSoundForAiSuggestion(event: {
  readonly from: number;
  readonly to: number;
  readonly kind?: "fix" | "style";
}): boolean {
  return playOperationSound(resolveOperationSoundCueForAiSuggestion(event));
}
