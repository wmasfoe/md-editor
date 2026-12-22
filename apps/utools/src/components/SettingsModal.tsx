import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AiActivationBeamOverlay,
  type AiActivationBeamTheme,
  type AiActivationBeamTrigger,
} from "@md-editor/app-ui/ai-beam";
import {
  SettingsShell,
  type SettingsTabItem,
  EditorSettingsPanel,
  AppearanceSettingsPanel,
  ShortcutSettingsPanel,
  settingsDescriptionClassName,
  settingsModuleClassName,
  settingsSectionTitleClassName,
} from "@md-editor/app-ui/settings";
import type { UtoolsSettings } from "../utools/db-storage";
import { resolveActiveUtoolsTheme } from "../utools/theme";
import { playOperationSound, setOperationSoundEnabled } from "@md-editor/app-ui/sound";
import { CloseIcon, InfoIcon } from "./Icons";
import { UtoolsAiSettingsPanel } from "./UtoolsAiSettingsPanel";
import { UTOOLS_SHORTCUTS } from "./settings-shortcuts";

export interface SettingsModalProps {
  readonly isOpen: boolean;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly settings: UtoolsSettings;
  readonly onUpdateSettings: (
    updater: Partial<UtoolsSettings> | ((prev: UtoolsSettings) => UtoolsSettings),
  ) => void;
  readonly onOpenDisclaimer: () => void;
}

interface UtoolsAiBeamGeometry {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function SettingsModal({
  isOpen,
  onCancel,
  onSave,
  settings,
  onUpdateSettings,
  onOpenDisclaimer,
}: SettingsModalProps) {
  const [selectedTabIndex, setSelectedTabIndex] = useState(0);
  const shellHostRef = useRef<HTMLDivElement | null>(null);
  const beamRefractionTargetRef = useRef<HTMLElement | null>(null);
  const beamCounterRef = useRef(0);
  const [beamTrigger, setBeamTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [beamGeometry, setBeamGeometry] = useState<UtoolsAiBeamGeometry | null>(null);
  const [beamTheme, setBeamTheme] = useState<AiActivationBeamTheme>("light");
  const [beamCancelToken, setBeamCancelToken] = useState(0);

  useEffect(() => {
    if (!isOpen) {
      setBeamTrigger(null);
      setBeamGeometry(null);
    }
  }, [isOpen]);

  /**
   * 「云端 AI」开关拨动瞬间：展开布局前同步测量开关中心相对设置弹窗容器的坐标。
   * 开启时播放 full 光束；关闭时递增 cancelToken，触发 180ms 柔和淡出打断。
   */
  const handleCloudEnabledChange = useCallback(
    (enabled: boolean, anchor: HTMLElement | null) => {
      if (!enabled) {
        setBeamCancelToken((token) => token + 1);
        return;
      }
      // uTools 仅有一个云端引擎：0 → 1 即首次点亮。先发提示音，不依赖光晕 DOM。
      const firstEngineEnable = !settings.ai.cloudEnabled;
      beamCounterRef.current += 1;
      const triggerId = `utools-ai-cloud-${beamCounterRef.current}`;
      if (firstEngineEnable) {
        playOperationSound("soft-thump", { actionId: triggerId });
      }
      const container = shellHostRef.current?.querySelector<HTMLElement>(
        "section[aria-labelledby='settings-shell-title']",
      );
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      const anchorRect = (anchor ?? container).getBoundingClientRect();
      const originX = anchorRect.left + anchorRect.width / 2 - containerRect.left;
      const originY = anchorRect.top + anchorRect.height / 2 - containerRect.top;
      beamRefractionTargetRef.current = container;
      setBeamTheme(resolveActiveUtoolsTheme(settings.theme));
      setBeamGeometry({
        left: containerRect.left,
        top: containerRect.top,
        width: containerRect.width,
        height: containerRect.height,
      });
      setBeamTrigger({
        id: triggerId,
        originX,
        originY,
        intensity: "full",
      });
    },
    [settings.ai.cloudEnabled, settings.theme],
  );

  const handleBeamComplete = useCallback((triggerId: string) => {
    setBeamTrigger((prev) => (prev && prev.id === triggerId ? null : prev));
  }, []);

  const tabs: readonly SettingsTabItem[] = useMemo(
    () => [
      {
        id: "editor",
        label: "编辑器配置",
        description: "排版与标记",
        panel: (
          <EditorSettingsPanel
            fontSize={{
              value: settings.fontSize,
              onChange: (size) => onUpdateSettings({ fontSize: size }),
            }}
            proseFont={{
              value: settings.proseFontFamily,
              onChange: (fam) => onUpdateSettings({ proseFontFamily: fam }),
            }}
            codeFont={{
              value: settings.codeFontFamily,
              onChange: (fam) => onUpdateSettings({ codeFontFamily: fam }),
            }}
            showLineNumbers={{
              checked: settings.showCodeBlockLineNumbers,
              onChange: (checked) => onUpdateSettings({ showCodeBlockLineNumbers: checked }),
            }}
            showInlineStyleMarkers={{
              checked: settings.showInlineStyleMarkers,
              onChange: (checked) => onUpdateSettings({ showInlineStyleMarkers: checked }),
            }}
            enableMarkdownLint={{
              checked: settings.enableMarkdownLint,
              onChange: (checked) => onUpdateSettings({ enableMarkdownLint: checked }),
            }}
            operationSound={{
              checked: settings.operationSoundEnabled,
              onChange: (checked) => {
                // uTools 设置是本地草稿：进度即时生效，取消时随父级恢复再同步。
                setOperationSoundEnabled(checked);
                onUpdateSettings({ operationSoundEnabled: checked });
              },
            }}
          />
        ),
      },
      {
        id: "appearance",
        label: "外观设置",
        description: "主题与色彩",
        panel: (
          <AppearanceSettingsPanel
            mode={settings.theme}
            onChangeMode={(theme) => onUpdateSettings({ theme })}
          />
        ),
      },
      {
        id: "ai",
        label: "AI 智能助写",
        description: "云端协议与预设",
        panel: (
          <UtoolsAiSettingsPanel
            aiSettings={settings.ai}
            onChangeAiSettings={(nextAi) =>
              onUpdateSettings((prev) => ({
                ...prev,
                ai: nextAi,
              }))
            }
            onOpenDisclaimer={onOpenDisclaimer}
            onCloudEnabledChange={handleCloudEnabledChange}
          />
        ),
      },
      {
        id: "shortcuts",
        label: "快捷键速查",
        description: "编辑命令",
        panel: <ShortcutSettingsPanel mode="readonly" shortcuts={UTOOLS_SHORTCUTS} />,
      },
      {
        id: "global",
        label: "uTools 快捷键",
        description: "全局呼出",
        panel: (
          <section className={settingsModuleClassName} aria-labelledby="global-shortcut-title">
            <div className="mb-4">
              <h2 id="global-shortcut-title" className={settingsSectionTitleClassName}>
                uTools 全局快捷键
              </h2>
              <p className={settingsDescriptionClassName}>把 Inkpoint 绑定为系统快捷入口。</p>
            </div>

            <div className="grid gap-5 text-[13px] leading-relaxed text-[var(--theme-text)]">
              <div className="flex gap-2 border-l-2 border-[var(--theme-primary)] pl-3 text-[var(--theme-control-text)]">
                <InfoIcon className="mt-0.5 size-4 shrink-0 text-[var(--theme-primary)]" />
                <p className="m-0">
                  在 uTools 偏好设置中，将 Inkpoint 的“速记便签”指令绑定为全局快捷键。
                </p>
              </div>

              <ol className="m-0 grid gap-3 pl-5">
                <li>
                  呼出 uTools 搜索框，输入 <code>偏好设置</code> 并回车打开。
                </li>
                <li>
                  切换到 <strong>全局快捷键</strong> 标签页，点击右上角的 <strong>+ 添加</strong>。
                </li>
                <li>
                  快捷键输入框内按下期望的全局按键组合（例如：<code>⌥ + 空格</code> 或{" "}
                  <code>Ctrl + Shift + M</code>）。
                </li>
                <li>
                  功能指令选择 <strong>Inkpoint: 速记便签</strong>。
                </li>
                <li>配置完成后，在任意应用界面按下该快捷键即可秒级呼出 Inkpoint，随手记下灵感。</li>
              </ol>
            </div>
          </section>
        ),
      },
    ],
    [handleCloudEnabledChange, onOpenDisclaimer, onUpdateSettings, settings],
  );

  return (
    <>
      <div ref={shellHostRef}>
        <SettingsShell
          variant="modal"
          open={isOpen}
          title="设置"
          subtitle="Inkpoint uTools 插件"
          tabs={tabs}
          selectedTabIndex={selectedTabIndex}
          onSelectTab={setSelectedTabIndex}
          onClose={onCancel}
          onSave={onSave}
          headerExtra={
            <button
              type="button"
              onClick={onCancel}
              className="grid size-8 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
              title="取消并关闭"
              aria-label="取消并关闭设置"
            >
              <CloseIcon className="size-4" />
            </button>
          }
          cancelText="取消"
          saveText="保存"
        />
      </div>
      {isOpen && beamGeometry ? (
        <div
          className="pointer-events-none fixed z-[60]"
          style={{
            left: beamGeometry.left,
            top: beamGeometry.top,
            width: beamGeometry.width,
            height: beamGeometry.height,
          }}
        >
          <AiActivationBeamOverlay
            trigger={beamTrigger}
            cancelToken={beamCancelToken}
            theme={beamTheme}
            cornerRadius={16}
            refractionTargetRef={beamRefractionTargetRef}
            onComplete={handleBeamComplete}
          />
        </div>
      ) : null}
    </>
  );
}
