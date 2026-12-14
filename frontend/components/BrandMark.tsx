"use client";

import { useBranding } from "@/lib/branding";

const SIZES = {
  sm: "w-7 h-7 text-xs",
  md: "w-8 h-8 text-sm",
  lg: "w-16 h-16 text-xl",
} as const;

/** The tenant's logo, or its initials in a tile when no logo is uploaded. */
export default function BrandMark({ size = "md" }: { size?: keyof typeof SIZES }) {
  const { logoUrl, initials, brandName } = useBranding();

  if (logoUrl) {
    return (
      // An object URL from an authenticated fetch, so next/image cannot load it.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={logoUrl}
        alt={`${brandName} logo`}
        className={`${SIZES[size]} rounded-lg object-contain shrink-0`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${SIZES[size]} bg-gradient-to-br from-blue-500 to-blue-700 rounded-lg flex items-center justify-center text-white font-bold shrink-0 shadow-sm`}
    >
      {initials}
    </div>
  );
}
