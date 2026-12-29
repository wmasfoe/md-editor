import { ChevronDownIcon } from "@heroicons/react/24/outline";
import type { ComponentProps } from "react";

type SitePreferenceSelectProps = Omit<ComponentProps<"select">, "aria-label"> & {
  label: string;
};

/** Keep the site navigation label visible while the browser handles selection and focus. */
export function SitePreferenceSelect({ label, children, ...props }: SitePreferenceSelectProps) {
  return (
    <label className="site-preference-select site-quiet-control">
      <span>{label}</span>
      <ChevronDownIcon aria-hidden />
      <select {...props}>{children}</select>
    </label>
  );
}
