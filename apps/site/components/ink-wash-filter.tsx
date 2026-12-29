/** Use separate displacement strengths for small and large wordmarks. */
export function InkWashFilter() {
  return (
    <svg aria-hidden className="pointer-events-none absolute h-0 w-0">
      <defs>
        {(["nav", "hero"] as const).map((size) => (
          <filter
            key={size}
            id={`inkpoint-ink-wash-${size}`}
            x="-12%"
            y="-18%"
            width="124%"
            height="140%"
            colorInterpolationFilters="sRGB"
          >
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.04 0.07"
              numOctaves="3"
              seed="4"
              result="grain"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="grain"
              scale={size === "nav" ? 0.4 : 1.8}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        ))}
      </defs>
    </svg>
  );
}
