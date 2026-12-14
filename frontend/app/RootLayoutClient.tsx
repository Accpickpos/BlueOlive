'use client';

import { QueryProvider } from "@/lib/QueryProvider";
import { AuthProvider } from "@/lib/AuthContext";
import { ThemeProvider } from "@/lib/theme";
import { BrandingProvider } from "@/lib/branding";
import { ReactNode } from "react";
import { ChunkErrorHandler } from "./ChunkErrorHandler";
import { CaretGuard } from "./CaretGuard";
export function RootLayoutClient({ children }: { children: ReactNode }) {
  return (
    <QueryProvider>
      <ThemeProvider>
      <AuthProvider>
      <BrandingProvider>
        <ChunkErrorHandler>
          <CaretGuard />
          <div className="flex-1 flex flex-col">
            {/* <Navbar /> */}
            <main className="p-6">{children}</main>
          </div>
        </ChunkErrorHandler>
      </BrandingProvider>
      </AuthProvider>
      </ThemeProvider>
    </QueryProvider>
  );
}
