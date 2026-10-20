import SearchBar from "@/components/SearchBar";

const NAV = [
  { href: "/", label: "Dashboard", icon: "🏠" },
  { href: "/pipeline", label: "Pipeline", icon: "📊" },
  { href: "/leads", label: "Leads", icon: "👤" },
  { href: "/companies", label: "Companies", icon: "🏢" },
  { href: "/campaigns", label: "Campaigns", icon: "📣" },
  { href: "/lists", label: "Lead lists", icon: "📋" },
  { href: "/follow-up", label: "Follow-up due", icon: "⏰" },
  { href: "/health", label: "Email health", icon: "💌" },
  { href: "/webhooks", label: "Activity log", icon: "🔔" },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Junipr</div>
        <nav>
          {NAV.map((item) => (
            <a key={item.href} href={item.href}>
              <span className="nav-icon">{item.icon}</span>
              {item.label}
            </a>
          ))}
        </nav>
      </aside>
      <div className="main">
        <div className="topbar">
          <SearchBar />
        </div>
        {children}
      </div>
    </div>
  );
}
