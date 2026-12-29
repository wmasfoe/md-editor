import { useEffect, useState, type ComponentType, type ReactNode } from "react";

/** Share cold loads and retain successful modules. Failed loads can be retried in place. */
export function createLazySurface<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  fallback: (retry: () => void, props: Props) => ReactNode,
  loading?: ComponentType,
) {
  let Loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;
  const Loading = loading;

  return function LazySurface(props: Props) {
    const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");

    useEffect(() => {
      if (Loaded || status !== "loading") return;
      let active = true;
      pending ??= load().then(
        (component) => (Loaded = component),
        (error: unknown) => {
          pending = undefined;
          console.error("[desktop] Failed to load an on-demand surface", error);
          throw error;
        },
      );
      void pending.then(
        () => {
          if (active) setStatus("ready");
        },
        () => {
          if (active) setStatus("failed");
        },
      );
      return () => {
        active = false;
      };
    }, [status]);

    if (Loaded) return <Loaded {...props} />;
    if (status === "failed") return fallback(() => setStatus("loading"), props);
    return Loading ? <Loading /> : null;
  };
}
