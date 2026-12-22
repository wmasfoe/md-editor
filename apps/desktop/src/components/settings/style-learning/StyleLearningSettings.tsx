/**
 * @file StyleLearningSettings.tsx
 * @description
 * 设置页“写作偏好”区块：总开关、自动找回、已学到的偏好（只读）、自定义偏好、
 * 参与学习的文章与排除列表、未关联目录与清除数据。
 *
 * 开关属于 AI 设置草稿，随“保存”一起持久化；画像与排除列表是本地学习数据，修改立即生效。
 */
import { Suspense, lazy, useMemo, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import { STANDARD_LOCAL_MODEL_ID, isLiteLocalModel, type AiSettings } from "@md-editor/ai";
import {
  STYLE_DIMENSIONS,
  STYLE_DIMENSION_DISABLED,
  STAT_DIMENSION_IDS,
  CLASS_DIMENSION_IDS,
  createEmptyStyleExclusionsDocument,
  isUserStyleExcluded,
  isRealSampleId,
  mergeStyleProfile,
  styleDimensionValues,
  type CustomStyleRule,
  type StyleDimensionId,
  type StyleProfileDocument,
  type StyleRuleRecord,
} from "@md-editor/ai/style";
import {
  SettingsCheckboxSwitch,
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsInputClassName,
  settingsRowDividerClassName,
  settingsRowDescClassName,
  settingsSmallButtonClassName,
  settingsTextButtonClassName,
} from "@md-editor/app-ui/settings";
import { CollapsibleReveal } from "../CollapsibleReveal";
import {
  findLinkedWorkspaceProfile,
  useStyleLearningStore,
} from "../../../app/ai/style-learning/style-learning-store";
import {
  clearStyleExclusions,
  clearStyleProfile,
  updateStyleProfile,
} from "../../../app/ai/style-learning/style-learning-host";
import { clearPendingEditFeedback } from "../../../app/ai/style-learning/edit-feedback-buffer";
import { useStyleLearningData } from "../../../app/ai/style-learning/use-style-learning-data";
import {
  excludeStylePath,
  restoreStylePath,
  requestOpenStyleSource,
  undoStyleRelinkTo,
} from "../../../app/ai/style-learning/style-exclusions";
import { useStyleLearningRoot } from "../../../app/ai/style-learning/use-style-learning-root";
import { useOptionalDesktopEditorActions } from "../../../app/context/DesktopEditorActionsContext";
import { useToastStore } from "../../../app/stores/toast-store";

const LocalAiRuntimeStyleLearningNotice = lazy(() =>
  import("../LocalAiRuntimeNotices").then((module) => ({
    default: module.LocalAiRuntimeStyleLearningNotice,
  })),
);

export interface StyleLearningSettingsProps {
  readonly aiSettingsDraft: AiSettings;
  readonly onChangeAiSettings: (settings: AiSettings) => void;
  /** 本地 Standard 模型是否已下载可用 */
  readonly standardModelReady: boolean;
  /** 本地推理运行时是否可用；未加载（undefined）时不展示提示避免首帧闪烁 */
  readonly runtimeReady?: boolean;
  readonly onDownloadStandardModel: (modelId: string) => void;
}

const ALL_DIMENSIONS: readonly StyleDimensionId[] = [...STAT_DIMENSION_IDS, ...CLASS_DIMENSION_IDS];

/** 自定义规则 id */
function newCustomRuleId(): string {
  return `c-${globalThis.crypto.randomUUID()}`;
}

/** 基于磁盘上的最新文档修改自定义规则，不会覆盖学习结果或其他窗口的修改 */
async function updateCustomRules(
  change: (current: readonly CustomStyleRule[]) => readonly CustomStyleRule[],
): Promise<void> {
  const next = await updateStyleProfile((latest) => ({
    ...latest,
    custom: change(latest.custom),
  }));
  useStyleLearningStore.getState().setProfile(next);
}

/** 清空当前排除列表（应用数据目录中的排除文档） */
async function clearExclusionList(): Promise<void> {
  await clearStyleExclusions();
  useStyleLearningStore.getState().setExclusions(createEmptyStyleExclusionsDocument());
}

function summarizeStyleProfile(profile: StyleProfileDocument | null): {
  readonly samples: number;
  readonly rules: number;
} {
  if (!profile) return { samples: 0, rules: 0 };
  const linkedWorkspaces = profile.workspaces.filter((entry) => entry.linkState === "linked");
  const samples = linkedWorkspaces.reduce((total, entry) => total + entry.samples.length, 0);
  const merged = mergeStyleProfile({
    global: profile.global.rules,
    workspace: linkedWorkspaces.flatMap((entry) => entry.rules),
    custom: profile.custom,
  });
  return { samples, rules: merged.rules.length };
}

export function StyleLearningSettings({
  aiSettingsDraft,
  onChangeAiSettings,
  standardModelReady,
  runtimeReady,
  onDownloadStandardModel,
}: StyleLearningSettingsProps) {
  const { t } = useTranslation();
  const styleLearning = aiSettingsDraft.styleLearning;
  // 独立设置窗口不运行学习，但要自己读取并跟随画像与排除列表的变化。
  useStyleLearningData(styleLearning.enabled);
  const profile = useStyleLearningStore((state) => state.profile);
  const summary = useMemo(() => summarizeStyleProfile(profile), [profile]);
  const [showManagement, setShowManagement] = useState(false);
  const setStyleLearning = (patch: Partial<AiSettings["styleLearning"]>) =>
    onChangeAiSettings({ ...aiSettingsDraft, styleLearning: { ...styleLearning, ...patch } });

  return (
    <div data-testid="style-learning-settings">
      <label
        className={`${settingsRowDividerClassName} flex min-h-[46px] cursor-pointer items-center justify-between gap-3.5 px-3.5 py-2.5`}
      >
        <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
          {t("settings.ai.styleEntryTitle")}
        </span>
        <SettingsCheckboxSwitch
          checked={styleLearning.enabled}
          onChange={(checked) => setStyleLearning({ enabled: checked })}
          testId="ai-style-learning-toggle"
        />
      </label>

      <CollapsibleReveal
        open={styleLearning.enabled}
        className={settingsRowDividerClassName}
        testId="ai-style-learning-reveal"
      >
        <div className="grid">
          <div className="flex min-h-[40px] items-center justify-between gap-3 px-3.5 py-2">
            <span
              className="min-w-0 flex-1 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]"
              data-testid="style-summary"
            >
              {t("settings.ai.styleSummary", {
                samples: summary.samples,
                rules: summary.rules,
              })}
            </span>
            <button
              type="button"
              className={settingsTextButtonClassName}
              aria-expanded={showManagement}
              onClick={() => setShowManagement((current) => !current)}
            >
              {t("settings.ai.manageStyle")}
            </button>
          </div>

          <CollapsibleReveal open={showManagement} className={settingsRowDividerClassName}>
            <div className="grid gap-4 px-3.5 py-3">
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="min-w-0 flex-1">
                  <span className={settingsFieldLabelClassName}>
                    {t("styleLearning.autoRelink")}
                  </span>
                  <span className={`block ${settingsRowDescClassName}`}>
                    {t("styleLearning.autoRelinkDesc")}
                  </span>
                </span>
                <SettingsCheckboxSwitch
                  checked={styleLearning.autoRelink}
                  onChange={(checked) => setStyleLearning({ autoRelink: checked })}
                />
              </label>

              {standardModelReady && runtimeReady === false ? (
                <Suspense fallback={null}>
                  <LocalAiRuntimeStyleLearningNotice />
                </Suspense>
              ) : null}

              {!standardModelReady ? (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--theme-bg-muted)] px-3 py-2"
                  role="status"
                >
                  <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                    {t("styleLearning.localOnly")}
                  </p>
                  <button
                    type="button"
                    className={settingsSmallButtonClassName}
                    onClick={() => onDownloadStandardModel(STANDARD_LOCAL_MODEL_ID)}
                  >
                    {t("styleLearning.downloadStandard")}
                  </button>
                </div>
              ) : null}

              {styleLearning.cloudConsent ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--theme-bg-muted)] px-3 py-2">
                  <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                    {t("styleLearning.consentGranted", {
                      origin: styleLearning.cloudConsent.origin,
                    })}
                  </p>
                  <button
                    type="button"
                    className={settingsSmallButtonClassName}
                    onClick={() => setStyleLearning({ cloudConsent: null })}
                  >
                    {t("styleLearning.consentRevoke")}
                  </button>
                </div>
              ) : null}

              {!aiSettingsDraft.cloudEnabled &&
              aiSettingsDraft.localModel.enabled &&
              isLiteLocalModel(aiSettingsDraft.localModel.modelId) ? (
                <p className={settingsDescriptionClassName}>{t("styleLearning.liteNotice")}</p>
              ) : null}

              <StyleProfileDataSection />
            </div>
          </CollapsibleReveal>
        </div>
      </CollapsibleReveal>
    </div>
  );
}

/** 已学到的偏好、自定义偏好、样本与排除列表等本地学习数据 */
function StyleProfileDataSection() {
  const { t } = useTranslation();
  const profile = useStyleLearningStore((state) => state.profile);
  const exclusions = useStyleLearningStore((state) => state.exclusions);
  const rootPath = useStyleLearningRoot();
  const actions = useOptionalDesktopEditorActions();
  const workspace = findLinkedWorkspaceProfile(profile, rootPath);
  const unlinked = profile?.workspaces.filter((entry) => entry.linkState === "unlinked") ?? [];
  const excluded = rootPath ? (exclusions.workspaces[rootPath] ?? []) : [];
  // 样本 id → 工作区相对路径，供规则的“查看来源”使用。
  // 工作区规则用裸样本 id；全局层的支持 id 形如 `workspaceId:sampleId`。
  // 每条来源都带上它所属工作区的根目录：全局证据可能来自别的工作区。
  const sourcePaths = new Map<string, { rootPath: string; relPath: string }>();
  for (const entry of profile?.workspaces ?? []) {
    for (const sample of entry.samples) {
      const target = { rootPath: entry.rootPath, relPath: sample.relPath };
      sourcePaths.set(sample.id, target);
      sourcePaths.set(`${entry.id}:${sample.id}`, target);
    }
  }
  const openSource = (source: { rootPath: string; relPath: string }) => {
    const absolute = joinPath(source.rootPath, source.relPath);
    if (actions) {
      void actions.openDocumentFromTree(absolute);
      return;
    }
    // 独立设置窗口没有编辑器动作：请求主窗口打开。
    void requestOpenStyleSource(absolute);
  };
  // 参与学习的文件列表只列出仍在参与的文件；被排除的只出现在下方“已排除”。
  const participating =
    workspace?.samples.filter((sample) => !isUserStyleExcluded(sample.relPath, excluded)) ?? [];

  const clearAll = async () => {
    // 清除会换新数据代次，正在进行的学习轮次提交时发现代次不同会丢弃结果；
    // 主窗口通过广播事件同步清空，内存中暂存的 AI 原文一并丢弃。
    clearPendingEditFeedback();
    await clearStyleProfile();
    useStyleLearningStore.getState().setProfile(null);
    useToastStore.getState().showToast(t("styleLearning.clearDone"));
  };

  return (
    <div className="grid gap-4">
      <section className="grid gap-2" aria-label={t("styleLearning.aiProfile")}>
        <h4 className={settingsFieldLabelClassName}>{t("styleLearning.aiProfile")}</h4>
        <ActiveRuleList
          title={t("styleLearning.workspaceLayer")}
          rules={workspace?.rules ?? []}
          sources={sourcePaths}
          onOpenSource={openSource}
        />
        {workspace?.relinkedFrom ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className={settingsDescriptionClassName}>
              {t("styleLearning.relinkedFrom", { root: workspace.relinkedFrom.rootPath })}
            </p>
            <button
              type="button"
              className={settingsSmallButtonClassName}
              onClick={() =>
                void undoStyleRelinkTo(
                  workspace.id,
                  workspace.rootPath,
                  workspace.relinkedFrom!.rootPath,
                )
              }
            >
              {t("styleLearning.undoRelink")}
            </button>
          </div>
        ) : null}
        <ActiveRuleList
          title={t("styleLearning.globalLayer")}
          rules={profile?.global.rules ?? []}
          sources={sourcePaths}
          onOpenSource={openSource}
        />
        <p className={settingsDescriptionClassName} data-testid="style-status-line">
          {t("styleLearning.statusLine", {
            time: workspace?.lastRoundAt
              ? new Date(workspace.lastRoundAt).toLocaleString()
              : t("styleLearning.never"),
            samples: participating.length,
            rules: (workspace?.rules ?? []).filter((rule) => rule.status === "active").length,
          })}
        </p>
      </section>

      <CustomRuleEditor
        rules={profile?.custom ?? []}
        onChange={(change) => void updateCustomRules(change)}
      />

      {rootPath ? (
        <section className="grid gap-2" aria-label={t("styleLearning.samplesTitle")}>
          <h4 className={settingsFieldLabelClassName}>{t("styleLearning.samplesTitle")}</h4>
          {participating.length > 0 ? (
            <ul className="grid max-h-48 gap-1 overflow-auto text-xs" data-testid="style-samples">
              {participating.map((sample) => (
                <li key={sample.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{sample.relPath}</span>
                  <button
                    type="button"
                    className={settingsSmallButtonClassName}
                    onClick={() => void excludeStylePath(rootPath, sample.relPath)}
                  >
                    {t("styleLearning.exclude")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={settingsDescriptionClassName}>{t("styleLearning.samplesEmpty")}</p>
          )}
          {excluded.length > 0 ? (
            <>
              <h4 className={settingsFieldLabelClassName}>{t("styleLearning.excludedTitle")}</h4>
              <ul className="grid gap-1 text-xs">
                {excluded.map((entry) => (
                  <li key={entry} className="flex items-center justify-between gap-2">
                    <span className="truncate">{entry}</span>
                    <button
                      type="button"
                      className={settingsSmallButtonClassName}
                      onClick={() => void restoreStylePath(rootPath, entry)}
                    >
                      {t("styleLearning.restore")}
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className={`${settingsSmallButtonClassName} justify-self-start`}
                onClick={() => void clearExclusionList()}
              >
                {t("styleLearning.clearExclusions")}
              </button>
            </>
          ) : null}
        </section>
      ) : null}

      {unlinked.length > 0 ? (
        <section className="grid gap-1" aria-label={t("styleLearning.unlinkedTitle")}>
          <h4 className={settingsFieldLabelClassName}>{t("styleLearning.unlinkedTitle")}</h4>
          <p className={settingsDescriptionClassName}>{t("styleLearning.unlinkedDesc")}</p>
          <ul className="grid gap-1 text-xs">
            {unlinked.map((entry) => (
              <li key={entry.id} className="truncate">
                {entry.rootPath}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <button
        type="button"
        className={`${settingsSmallButtonClassName} justify-self-start`}
        onClick={() => void clearAll()}
      >
        {t("styleLearning.clear")}
      </button>
    </div>
  );
}

/** 只读展示某一层已生效的规则，并给出每条规则的来源文章 */
function ActiveRuleList({
  title,
  rules,
  sources,
  onOpenSource,
}: {
  readonly title: string;
  readonly rules: readonly StyleRuleRecord[];
  /** 样本 id → 所属工作区根目录与相对路径 */
  readonly sources: ReadonlyMap<string, { rootPath: string; relPath: string }>;
  readonly onOpenSource: (source: { rootPath: string; relPath: string }) => void;
}) {
  const { t } = useTranslation();
  const active = rules.filter((rule) => rule.status === "active");
  return (
    <div className="grid gap-1">
      <span className="text-xs text-[var(--theme-control-subtle)]">{title}</span>
      {active.length === 0 ? (
        <p className={settingsDescriptionClassName}>{t("styleLearning.aiProfileEmpty")}</p>
      ) : (
        <ul className="grid gap-1 text-sm" data-testid="style-active-rules">
          {active.map((rule) => {
            // 只统计真实文章；编辑反馈的 edit: 伪 id 不是文件。
            // 来源：该规则各轮支持过的真实文章（编辑反馈的伪 id 不算）。
            const sampleIds = [
              ...new Set(
                rule.rounds.flatMap((round) => round.supportSampleIds.filter(isRealSampleId)),
              ),
            ];
            const resolved = sampleIds
              .map((id) => ({ id, target: sources.get(id) }))
              .filter(
                (entry): entry is { id: string; target: { rootPath: string; relPath: string } } =>
                  Boolean(entry.target),
              );
            return (
              <li key={rule.dimension} className="grid gap-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span>{STYLE_DIMENSIONS[rule.dimension].templates[rule.value]}</span>
                  <span className="shrink-0 text-xs text-[var(--theme-control-subtle)]">
                    {t("styleLearning.sources", { count: resolved.length })}
                  </span>
                </div>
                {resolved.length > 0 ? (
                  <ul className="grid gap-0.5 text-xs" data-testid="style-rule-sources">
                    {resolved.slice(0, 5).map((entry) => (
                      <li key={`${entry.id}:${entry.target.relPath}`}>
                        <button
                          type="button"
                          className="max-w-full truncate text-left text-[var(--theme-control-subtle)] underline-offset-2 hover:text-[var(--theme-primary)] hover:underline"
                          title={t("styleLearning.openSource")}
                          onClick={() => onOpenSource(entry.target)}
                        >
                          {entry.target.relPath}
                        </button>
                      </li>
                    ))}
                    {resolved.length > 5 ? (
                      <li className="text-[var(--theme-control-subtle)]">
                        {t("styleLearning.sourcesMore", { count: resolved.length - 5 })}
                      </li>
                    ) : null}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 自定义偏好：自由文本，或覆盖某个维度 */
function CustomRuleEditor({
  rules,
  onChange,
}: {
  readonly rules: readonly CustomStyleRule[];
  /** 以函数形式提交修改，基于最新的规则列表计算结果 */
  readonly onChange: (
    change: (current: readonly CustomStyleRule[]) => readonly CustomStyleRule[],
  ) => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [dimension, setDimension] = useState<StyleDimensionId>(ALL_DIMENSIONS[0]!);
  const [value, setValue] = useState<string>(styleDimensionValues(ALL_DIMENSIONS[0]!)[0]!);
  const values = useMemo(() => styleDimensionValues(dimension), [dimension]);

  return (
    <section className="grid gap-2" aria-label={t("styleLearning.customTitle")}>
      <h4 className={settingsFieldLabelClassName}>{t("styleLearning.customTitle")}</h4>
      <p className={settingsDescriptionClassName}>{t("styleLearning.customDesc")}</p>
      {rules.length > 0 ? (
        <ul className="grid gap-1 text-sm">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-baseline justify-between gap-3">
              <span>
                {rule.kind === "note"
                  ? rule.text
                  : rule.value === STYLE_DIMENSION_DISABLED
                    ? `${STYLE_DIMENSIONS[rule.dimension].label}：${t("styleLearning.customDimensionNone")}`
                    : STYLE_DIMENSIONS[rule.dimension].templates[rule.value]}
              </span>
              <button
                type="button"
                className={settingsSmallButtonClassName}
                onClick={() =>
                  onChange((current) => current.filter((candidate) => candidate.id !== rule.id))
                }
              >
                {t("styleLearning.remove")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <input
          className={settingsInputClassName}
          value={note}
          placeholder={t("styleLearning.customPlaceholder")}
          onChange={(event) => setNote(event.target.value)}
        />
        <button
          type="button"
          className={settingsSmallButtonClassName}
          disabled={!note.trim()}
          onClick={() => {
            const text = note.trim();
            onChange((current) => [...current, { kind: "note", id: newCustomRuleId(), text }]);
            setNote("");
          }}
        >
          {t("styleLearning.customAdd")}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-[var(--theme-control-subtle)]">
          {t("styleLearning.customDimension")}
        </span>
        <select
          className={settingsInputClassName}
          value={dimension}
          aria-label={t("styleLearning.customDimension")}
          onChange={(event) => {
            const next = event.target.value as StyleDimensionId;
            setDimension(next);
            setValue(styleDimensionValues(next)[0]!);
          }}
        >
          {ALL_DIMENSIONS.map((id) => (
            <option key={id} value={id}>
              {STYLE_DIMENSIONS[id].label}
            </option>
          ))}
        </select>
        <select
          className={settingsInputClassName}
          value={value}
          aria-label={STYLE_DIMENSIONS[dimension].label}
          onChange={(event) => setValue(event.target.value)}
        >
          {values.map((option) => (
            <option key={option} value={option}>
              {STYLE_DIMENSIONS[dimension].templates[option]}
            </option>
          ))}
          <option value={STYLE_DIMENSION_DISABLED}>{t("styleLearning.customDimensionNone")}</option>
        </select>
        <button
          type="button"
          className={settingsSmallButtonClassName}
          onClick={() =>
            onChange((current) => [
              // 同一维度只保留最新的一条覆盖规则。
              ...current.filter((rule) => rule.kind === "note" || rule.dimension !== dimension),
              { kind: "dimension", id: newCustomRuleId(), dimension, value },
            ])
          }
        >
          {t("styleLearning.customAdd")}
        </button>
      </div>
    </section>
  );
}

/** 工作区相对路径 → 绝对路径（统一用 `/`） */
function joinPath(rootPath: string, relPath: string): string {
  return `${rootPath.replace(/[\\/]+$/u, "")}/${relPath}`;
}
