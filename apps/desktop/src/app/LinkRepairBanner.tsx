import { XMarkIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { cx } from "../lib/cx";
import { useToastStore, type ToastState } from "./stores/toast-store";

/**
 * @file LinkRepairBanner.tsx
 * @module apps/desktop/app/LinkRepairBanner
 * @description
 * 移动 / 改名之后「N 个文档的 M 处链接可修复」入口的**编辑区底部浮层**。
 *
 * 为什么与通用通知分开：这是唯一一个「常驻在正文底部、需要足够点击面积、可以暂停」的入口。
 * 通用通知是顶部大胶囊（装饰圆点 + 内嵌描边操作标签），把它压在编辑区底部会遮住正文末行，
 * 也与 Inkpoint「无边框静默控件」不符。入口类型由 `useToastStore` 的 `kind` **显式**声明，
 * 不按翻译后的文案推断（四种语言措辞完全不同）。
 *
 * 行为契约（DESIGN.md §8.3）：
 * - 非模态、不抢焦点、12s 后自动收起；
 * - 悬停或键盘焦点进入即暂停，离开后在剩余时间上继续（视觉倒计时与宿主的放弃计时器同步暂停）；
 * - `Esc` 收起本入口，但不吞其它浮层/编辑快捷键的 `Esc`（别人已处理的按键直接让出）；
 * - 收起（点击关闭 / `Esc` / 超时）只是关掉入口，修复队列本身的生命周期由 `link-update-store` 决定。
 */

/** 缺省展示时长：与 `link-update-store` 的 12s 提示保持一致。 */
const DEFAULT_DURATION_MS = 12_000;

/** 收起入口 = 清空提示（宿主订阅到「提示已不在」后走既有的放弃语义）。 */
function dismiss(): void {
  useToastStore.getState().showToast(null);
}

/**
 * 底部浮层入口。
 *
 * `toast` 为 `null` 或不是链接修复类型时什么都不渲染：同一个状态绝不会同时出现两条入口。
 * 每条提示用 `key` 重新挂载，暂停计时与「当前显示长版还是短版」都随之归零。
 */
export function LinkRepairBanner({ toast }: { readonly toast: ToastState | null }) {
  if (!toast || toast.kind !== "link-repair") {
    return null;
  }
  return <LinkRepairBannerContent key={toast.id} toast={toast} />;
}

function LinkRepairBannerContent({ toast }: { readonly toast: ToastState }) {
  const { t } = useTranslation();
  const [isPaused, setIsPaused] = useState(false);
  const slotRef = useRef<HTMLSpanElement>(null);
  const measurerRef = useRef<HTMLSpanElement>(null);
  const showsLongMessage = useFitsInSlot(slotRef, measurerRef, toast.message, toast.shortMessage);
  const visibleMessage = showsLongMessage ? toast.message : (toast.shortMessage ?? toast.message);

  usePausableDismiss(toast.durationMs ?? DEFAULT_DURATION_MS, isPaused);
  usePausedStateSync(isPaused);
  useEscapeToDismiss();

  return (
    <div
      data-testid="link-repair-banner-region"
      className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4"
    >
      <div
        data-toast={toast.id}
        data-toast-kind="link-repair"
        data-testid="link-repair-banner"
        // 暂停态可观测（截图/自动化需要区分「悬停暂停」与「正常计时」）。
        data-paused={isPaused ? "true" : "false"}
        // `role="status"` + `aria-live` 自带礼貌播报：状态变化（出现、被替换）只播报一次。
        role="status"
        aria-live="polite"
        aria-atomic="true"
        // 暂停信号只挂在指针/焦点事件上：进入即停，离开即续，术语与常见通知条一致。
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
        onFocus={() => setIsPaused(true)}
        onBlur={(event) => {
          // 焦点在两个按钮之间移动（relatedTarget 仍在条内）不算离开。
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setIsPaused(false);
        }}
        className={cx(
          // 单层低对比浮层：一个色阶（`--theme-bg-muted`）承担结构，发丝边与轻投影只做氛围，
          // 不叠加第二层卡片、不引入第二套磨砂材质（DESIGN.md §3.3 白名单不含此入口）。
          "pointer-events-auto flex h-10 w-full max-w-[min(440px,100%)] select-none items-center gap-2.5",
          "rounded-xl bg-[var(--theme-bg-muted)] px-3.5 text-[13px] leading-none",
          "border-[0.5px] border-[var(--theme-border)] shadow-[var(--theme-shadow)]",
          "motion-safe:animate-[ink-rise-in_160ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none",
        )}
      >
        <span
          ref={slotRef}
          data-testid="link-repair-banner-slot"
          className="relative min-w-0 flex-1"
        >
          {/* 量具：始终按「完整长版」排一次宽度，用来判断长版在当前宽度下是否放得下。
              绝对定位 + `nowrap` 不参与布局，`scrollWidth` 就是完整文案的自然宽度。 */}
          <span
            ref={measurerRef}
            data-testid="link-repair-banner-measure"
            aria-hidden="true"
            className="pointer-events-none invisible absolute inset-y-0 left-0 whitespace-nowrap text-[13px]"
          >
            {toast.message}
          </span>
          <span
            data-testid="link-repair-banner-message"
            title={toast.message}
            aria-hidden={showsLongMessage ? undefined : true}
            className="block truncate text-[var(--theme-control-text)]"
          >
            {visibleMessage}
          </span>
          {showsLongMessage ? null : (
            // 视觉上换成短版时，读屏仍然播报完整文案（不重复读两遍）。
            <span className="sr-only">{toast.message}</span>
          )}
        </span>
        {toast.action ? (
          <button
            type="button"
            data-testid="link-repair-banner-action"
            // 唯一的主题主色文本动作：无框、无内胶囊，靠柔底承托悬停与焦点。
            className="shrink-0 rounded-md px-1.5 py-1 text-[13px] font-medium text-[var(--theme-primary)] transition-colors duration-120 ease-out hover:bg-[var(--theme-primary-soft)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
            onClick={() => {
              // 先开清单再收起入口：`openDialog()` 会同步把 `dialogOpen` 置真，
              // 之后清空提示时宿主不会再把它当成「用户放弃队列」而清空计划。
              toast.action?.run();
              dismiss();
            }}
          >
            {toast.action.label}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="link-repair-banner-dismiss"
          aria-label={t("common.close")}
          title={t("common.close")}
          className="grid size-6 shrink-0 place-items-center rounded-md border-0 bg-transparent text-[var(--theme-muted)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
          onClick={dismiss}
        >
          <XMarkIcon className="size-[13px] stroke-[1.8]" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/**
 * 完整长文案是否放得下。
 *
 * 放不下且存在短版（「N 处链接可修复」）时改用短版；仍然放不下就交给 CSS 省略号，
 * 完整文案在 `title` 与读屏路径里保留（见组件里的 `sr-only`）。
 * 用 `ResizeObserver` 而不是一次测量：窗口变窄 / 侧栏展开都会改变可用宽度。
 */
function useFitsInSlot(
  slotRef: RefObject<HTMLElement | null>,
  measurerRef: RefObject<HTMLElement | null>,
  message: string,
  shortMessage: string | undefined,
): boolean {
  const hasShortMessage = shortMessage !== undefined && shortMessage !== "";
  const [fits, setFits] = useState(true);

  useLayoutEffect(() => {
    if (!hasShortMessage) {
      setFits(true);
      return;
    }
    const slot = slotRef.current;
    const measurer = measurerRef.current;
    if (!slot || !measurer) {
      return;
    }
    const measure = () => setFits(measurer.scrollWidth <= slot.clientWidth + 1);
    measure();
    if (typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => observer.disconnect();
  }, [hasShortMessage, message, shortMessage, slotRef, measurerRef]);

  return fits;
}

/**
 * 可暂停的自动收起。
 *
 * 每次出现都是新的组件实例（外层按 `toast.id` 给了 `key`），所以这里只需处理
 * 「暂停 → 记住剩余时间；恢复 → 在剩余时间上继续」。
 */
function usePausableDismiss(durationMs: number, isPaused: boolean): void {
  const remainingRef = useRef(durationMs);
  const startedAtRef = useRef(0);

  useEffect(() => {
    if (isPaused) {
      return;
    }
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      remainingRef.current = 0;
      dismiss();
    }, remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(
        0,
        remainingRef.current - (Date.now() - startedAtRef.current),
      );
    };
  }, [isPaused]);
}

/** 把暂停态写回提示 store：宿主的放弃计时器据此同步暂停/继续。 */
function usePausedStateSync(isPaused: boolean): void {
  useEffect(() => {
    useToastStore.getState().setToastPaused(isPaused);
    return () => useToastStore.getState().setToastPaused(false);
  }, [isPaused]);
}

/**
 * `Esc` 收起入口，但不吞别人的 `Esc`。
 *
 * 关键约束：
 * - 监听挂在 `window` 的**冒泡**阶段：编辑器 keymap、HeadlessUI 弹层、设置窗口这些
 *   更靠近事件目标的处理器都先跑；它们已经处理过（`defaultPrevented`）的按键我们直接让出；
 * - 有任何模态 / 菜单浮层开着时不响应：`Esc` 属于那个浮层，收起入口会抢走它的关闭动作；
 * - 输入法组词中的 `Esc`（取消候选）不算收起；
 * - 不 `preventDefault`、不 `stopPropagation`：文本域的快捷键与后续处理器行为完全不变。
 */
function useEscapeToDismiss(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // 浮层优先级：模态对话框 / 菜单开着的 `Esc` 归它们，入口让位。
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      dismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
