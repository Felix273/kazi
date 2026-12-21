import "@/app/globals.css";
import React from "react";
import { AuthProvider } from "@/context/AuthContext";
import { AdminShell } from "@/components/AdminShell";

export const metadata = {
  title: "Kazi Admin Dashboard",
  description: "Operations and monitoring dashboard for Kazi marketplace",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-transparent font-sans antialiased text-slate-900">
        <AuthProvider>
          <AdminShell>{children}</AdminShell>
        </AuthProvider>
      </body>
    </html>
  );
}
