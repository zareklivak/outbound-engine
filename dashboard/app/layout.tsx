import "./globals.css";

export const metadata = {
  title: "Junipr Outbound Engine",
  description: "Internal CRM dashboard",
};

// Kept minimal on purpose: the sidebar shell lives in app/(app)/layout.tsx
// so it wraps every authenticated page but NOT /login, which needs the
// full viewport for its own centered card layout.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
