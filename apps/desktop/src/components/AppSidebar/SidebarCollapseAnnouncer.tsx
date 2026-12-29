import { useEffect, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { canHandOffSidebarFocus, SIDEBAR_EDITOR_REGION_SELECTOR } from "./sidebar-focus";

export interface SidebarCollapseAnnouncerProps {
  /**
   * 把焦点交还编辑器，返回**是否真的交了出去**。
   *
   * 返回 false 的情形：欢迎页还没有挂载渲染器（`getRendererPorts()` 是 `editor-not-mounted`），
   * 此时播报区会把焦点回落到刚挂载的左缘把手 —— 焦点不能停在 body（§9）。
   */
  readonly onRestoreEditorFocus?: () => boolean;
}

/**
 * 收起侧栏的**无障碍收尾**：礼貌播报 + 焦点交接。
 *
 * 为什么单独留一个组件：收起现在只有「侧栏整块滑出 + 左缘把手淡入」两件事，没有 ghost、
 * 没有弧线，但「侧栏已收起，可从窗口左缘展开」的播报与「焦点不能掉回 body」的交接仍然必须发生
 * （§9）。两者都只在**真的收起了一次**时触发，所以按 `announcementId` **去重**执行：
 * 语言切换、主题切换、父级任何重渲染都不该重放播报，也不该再抢一次焦点。
 *
 * 播报区的文本走**命令式**写入（`textContent`），不是 React 状态：见下方 effect 注释 ——
 * 声明式写法在「清空 → 写入同一句文案」这条路径上会被 React 合批成零次 DOM 变化。
 */
export function SidebarCollapseAnnouncer({ onRestoreEditorFocus }: SidebarCollapseAnnouncerProps) {
  const { t } = useTranslation();
  const announcementId = useSidebarChromeStore((state) => state.announcementId);
  const focusVacates = useSidebarChromeStore((state) => state.focusVacatesOnToggle);
  const isSidebarVisible = useSidebarStore((state) => state.isSidebarVisible);
  const liveRegionRef = useRef<HTMLParagraphElement | null>(null);

  /**
   * 已经**处理完成**的 `announcementId`（同一个 id 只播一次、只交还一次焦点）。
   *
   * 记的是「完成后」而不是「开始前」：StrictMode 的「挂载 → 卸载 → 再挂载」会取消第一次的
   * rAF，如果一开始就把 id 记下，开发模式下这一次收起就永远不会有播报 / 焦点交接。
   */
  const announcedId = useRef(0);
  const handledFocusId = useRef(0);

  // 文案与回调都**现读**，不进依赖：它们只应在「真的收起了一次」的那一刻被取用。
  // 语言切换会让 `t` 的返回值与身份都变，回调的身份也会随父级重渲染变化 —— 都不该触发重播。
  const translateRef = useRef(t);
  translateRef.current = t;
  const restoreFocusRef = useRef(onRestoreEditorFocus);
  restoreFocusRef.current = onRestoreEditorFocus;

  // 展开 / 任意打断：立刻取消停留窗口（§5.2.1 打断）。
  useEffect(() => {
    if (!isSidebarVisible) {
      return;
    }
    useSidebarChromeStore.getState().cancelReveal();
  }, [isSidebarVisible]);

  // 收起播报（§9）：每次收起都必须让 live region 的文本**真的变化两次**（文案 → 空 → 文案），
  // 读屏才会重复播报同一句文案。
  //
  // 为什么直接写 DOM 而不是 `setAnnouncement`：一次 effect 里「先置空、下一帧再写文案」会被
  // React 合成一个批次 —— 终值与旧值相同，DOM 一次都没变，第二次收起以后 `role="status"`
  // 就彻底静音了（这正是 review 报的那个 bug）。`textContent` 写入每次都落到真实 DOM 上；
  // 这个 `<p>` 没有 React 子节点，React 不会回冲这里写的内容。
  useEffect(() => {
    const node = liveRegionRef.current;
    if (announcementId === 0 || announcementId === announcedId.current || !node) {
      return;
    }
    const id = announcementId;
    node.textContent = "";
    const frame = window.requestAnimationFrame(() => {
      // 在 rAF 里现读语言：播报文案永远是「收起那一刻」的语言。
      node.textContent = translateRef.current("sidebar.collapsedAnnouncement");
      announcedId.current = id;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId]);

  // 焦点交接（§9）：这次切换会让焦点失所时（侧栏整块 inert，或焦点在随后卸载的控件上），
  // 键盘用户不能留在一个「焦点掉回 body」的黑洞里。
  //
  // 只看 id 变化，不看回调身份：父级重渲染换了一个 `onRestoreEditorFocus` 引用，不应该再抢一次焦点。
  useEffect(() => {
    if (isSidebarVisible || announcementId === 0 || announcementId === handledFocusId.current) {
      return;
    }
    const id = announcementId;
    if (!focusVacates) {
      // 焦点本来就在编辑器里（快捷键 / 命令面板收起）：什么都不做。
      handledFocusId.current = id;
      return;
    }
    let frame: number;
    const restore = () => {
      if (
        useSidebarStore.getState().isSidebarVisible ||
        useSidebarChromeStore.getState().announcementId !== id
      )
        return;
      if (!canHandOffSidebarFocus()) {
        handledFocusId.current = id;
        return;
      }
      if (document.querySelector(`${SIDEBAR_EDITOR_REGION_SELECTOR}[inert]`)) {
        frame = window.requestAnimationFrame(restore);
        return;
      }
      const restored = restoreFocusRef.current?.() ?? false;
      if (!restored) {
        // 没有编辑器接手（欢迎页）：焦点交给刚挂载的左缘把手，不能停在 body。
        useSidebarChromeStore.getState().requestHandleFocus();
      }
      handledFocusId.current = id;
    };
    frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId, focusVacates, isSidebarVisible]);

  return <p ref={liveRegionRef} role="status" aria-live="polite" className="sr-only" />;
}
