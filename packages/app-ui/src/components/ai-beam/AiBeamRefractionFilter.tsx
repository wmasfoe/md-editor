/**
 * @file AiBeamRefractionFilter.tsx
 * @description 边缘保护的 SVG 玻璃折射滤镜（rgb 色散 / single 单通道）。
 *
 * 位移图链路：
 * 1. `ring`：凸面玻璃环法线位移图（叠到 `rgb(128,128,128)` 中性底）；
 * 2. `edgeMask`：四边 20px 安全保护羽化蒙版（容器四边 alpha 精确为 0，0..20px 平滑升至 1）；
 * 3. `ringGuarded = ring in edgeMask`：把位移图 alpha 按蒙版衰减，`rgb(128,128,128)` 即零位移；
 * 4. 再按 `rgb` 或 `single` 模式做 `feDisplacementMap` 折射。
 */

import { useMemo, type RefObject } from "react";
import { GLASS_RING_EDGE_GUARD_PX, getEdgeGuardMaskDataUrl } from "./displacement-map";

const EDGE_GUARD_MASK_BOOTSTRAP_SIZE = 256;

/** 滤镜内部需要逐帧更新的 SVG 元素引用集合。 */
export interface AiBeamRefractionFilterRefs {
  readonly ringImage: RefObject<SVGFEImageElement | null>;
  readonly edgeMask: RefObject<SVGFEImageElement | null>;
  readonly dispR: RefObject<SVGFEDisplacementMapElement | null>;
  readonly dispG: RefObject<SVGFEDisplacementMapElement | null>;
  readonly dispB: RefObject<SVGFEDisplacementMapElement | null>;
  readonly dispSingle: RefObject<SVGFEDisplacementMapElement | null>;
}

/** `AiBeamRefractionFilter` 属性。 */
export interface AiBeamRefractionFilterProps {
  readonly filterId: string;
  readonly mode: "rgb" | "single" | "off";
  readonly refs: AiBeamRefractionFilterRefs;
  /** 已就绪的玻璃环位移图 href：首次挂载即写入 feImage，避免无 href 的空白帧。 */
  readonly ringDisplacementUrl?: string | null;
}

/** 挂载在浮层内的零尺寸 SVG 滤镜定义。 */
export function AiBeamRefractionFilter({
  filterId,
  mode,
  refs,
  ringDisplacementUrl = null,
}: AiBeamRefractionFilterProps) {
  const edgeMaskBootstrapUrl = useMemo(
    () => getEdgeGuardMaskDataUrl(EDGE_GUARD_MASK_BOOTSTRAP_SIZE, EDGE_GUARD_MASK_BOOTSTRAP_SIZE),
    [],
  );

  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      data-ai-beam-filter=""
      style={{ position: "absolute", width: 0, height: 0, pointerEvents: "none" }}
    >
      <defs>
        <filter
          id={filterId}
          x="0%"
          y="0%"
          width="100%"
          height="100%"
          filterUnits="objectBoundingBox"
          primitiveUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
          data-ai-beam-filter-mode={mode}
        >
          <feFlood floodColor="rgb(128,128,128)" result="neutral" />
          <feImage
            ref={refs.ringImage}
            x="0"
            y="0"
            width="10"
            height="10"
            preserveAspectRatio="none"
            href={ringDisplacementUrl ?? undefined}
            xlinkHref={ringDisplacementUrl ?? undefined}
            result="ring"
            data-ai-beam-role="ring-displacement"
          />
          {/* 四边 20px 安全保护羽化蒙版：把距容器四边 0..20px 的位移图 alpha 渐变为 0 */}
          <feImage
            ref={refs.edgeMask}
            x="0"
            y="0"
            width={EDGE_GUARD_MASK_BOOTSTRAP_SIZE}
            height={EDGE_GUARD_MASK_BOOTSTRAP_SIZE}
            preserveAspectRatio="none"
            href={edgeMaskBootstrapUrl}
            xlinkHref={edgeMaskBootstrapUrl}
            result="edgeMask"
            data-ai-beam-role="edge-guard-mask"
            data-ai-beam-edge-guard-px={GLASS_RING_EDGE_GUARD_PX}
          />
          <feComposite in="ring" in2="edgeMask" operator="in" result="ringGuarded" />
          <feComposite in="ringGuarded" in2="neutral" operator="over" result="map" />
          {mode === "rgb" ? (
            <>
              <feDisplacementMap
                ref={refs.dispR}
                in="SourceGraphic"
                in2="map"
                scale="0"
                xChannelSelector="R"
                yChannelSelector="G"
                result="dR"
              />
              <feColorMatrix
                in="dR"
                type="matrix"
                values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                result="cR"
              />
              <feDisplacementMap
                ref={refs.dispG}
                in="SourceGraphic"
                in2="map"
                scale="0"
                xChannelSelector="R"
                yChannelSelector="G"
                result="dG"
              />
              <feColorMatrix
                in="dG"
                type="matrix"
                values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                result="cG"
              />
              <feDisplacementMap
                ref={refs.dispB}
                in="SourceGraphic"
                in2="map"
                scale="0"
                xChannelSelector="R"
                yChannelSelector="G"
                result="dB"
              />
              <feColorMatrix
                in="dB"
                type="matrix"
                values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                result="cB"
              />
              <feComposite in="cR" in2="cG" operator="arithmetic" k2="1" k3="1" result="cRG" />
              <feComposite in="cRG" in2="cB" operator="arithmetic" k2="1" k3="1" />
            </>
          ) : (
            <feDisplacementMap
              ref={refs.dispSingle}
              in="SourceGraphic"
              in2="map"
              scale="0"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          )}
        </filter>
      </defs>
    </svg>
  );
}
