import "@/app/globals.css";
import React from "react";
import type { Metadata } from "next";
import { AuthProvider } from "@/context/AuthContext";
import AdminShell from "@/components/AdminShell";

export const metadata: Metadata = {
  title: "Kazi back office",
  description: "Runs the Kazi marketplace",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900 font-sans antialiased">
        <AuthProvider>
          <AdminShell>{children}</AdminShell>
        </AuthProvider>
      </body>
    </html>
  );
}
