"use client";

import { useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  BadgeCheck,
  ListChecks,
  Bot,
  CalendarDays,
  Columns3,
  ClipboardList,
  Image as ImageIcon,
  Megaphone,
  Gauge,
  LayoutDashboard,
  MessageSquareText,
  Newspaper,
  Settings,
  ShieldCheck,
  Send,
  Sparkles,
  Menu,
  X,
  Moon,
  Sun,
} from "lucide-react";
import { ThemeToggle } from "@/components/layout/theme-toggle";

const navGroups = [
  {
    label: "Command",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { href: "/planner", label: "Planner", icon: ClipboardList },
      { href: "/plans", label: "Plans", icon: Columns3 },
      { href: "/chat", label: "Quill Chat", icon: MessageSquareText },
      { href: "/actions", label: "AI Actions", icon: ListChecks },
    ],
  },
  {
    label: "Creation",
    items: [
      { href: "/content", label: "Content", icon: Sparkles },
      { href: "/blogs", label: "Blogs", icon: Newspaper },
      { href: "/assets", label: "Assets", icon: ImageIcon },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/schedule", label: "Schedule", icon: CalendarDays },
      { href: "/publishing", label: "Publishing", icon: Send },
      { href: "/campaigns", label: "Campaigns", icon: Megaphone },
      { href: "/automations", label: "Automations", icon: Bot },
    ],
  },
  {
    label: "Intelligence",
    items: [
      { href: "/brands", label: "Brand Kits", icon: BadgeCheck },
      { href: "/quality", label: "Quality", icon: Gauge },
      { href: "/analytics", label: "Analytics", icon: BarChart3 },
      { href: "/social-accounts", label: "Social", icon: ShieldCheck },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/admin/approvals", label: "Approvals", icon: ShieldCheck },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

const IXARA_LOGO_URL = "https://media.ixara.tech/wp-content/uploads/2026/07/ChatGPT-Image-Jul-27-2026-08_54_51-PM.png";

export function AppSidebar() {
  const pathname = usePathname();
  const menu = useRef<HTMLDialogElement>(null);
  const closeMenu = () => menu.current?.close();
  const navigation = (mobile = false) => (

    <>
      <div className="sidebar__brand">
        <div className="sidebar__logo">
          <Image
            alt="Ixara logo"
            height={74}
            priority
            src={IXARA_LOGO_URL}
            width={220}
          />
        </div>

        <h1>Content Command</h1>
        <p>AI-operated editorial workspace for planning, publishing, and performance intelligence.</p>
      </div>

      <nav aria-label="Workspace navigation" className="nav-groups">
        {navGroups.map((group) => (
          <section className="nav-group" key={group.label}>
            <p className="nav-group__label">{group.label}</p>
            <ul className="nav-list">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href || pathname.startsWith(`${item.href}/`);

                return (
                  <li key={item.href}>
                    <Link className="nav-link" data-active={isActive} aria-current={isActive ? "page" : undefined} href={item.href} onClick={mobile ? closeMenu : undefined}>
                      <Icon size={18} />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </nav>
      <div className="sidebar__footer">
        <ThemeToggle darkIcon={Moon} lightIcon={Sun} />
      </div>
    </>
  );

  return (
    <>
      <aside className="sidebar">{navigation()}</aside>
      <header className="mobile-workspace-bar">
        <Link href="/dashboard" className="mobile-workspace-brand">Ixara Content</Link>
        <button type="button" className="mobile-menu-button" aria-label="Open navigation" aria-haspopup="dialog" onClick={() => menu.current?.showModal()}><Menu size={24} /></button>
      </header>
      <dialog ref={menu} className="mobile-workspace-menu" aria-label="Workspace navigation" onClick={(event) => { if (event.target === event.currentTarget) closeMenu(); }}>
        <div className="mobile-workspace-menu__inner">
          <div className="mobile-workspace-menu__heading"><strong>Navigation</strong><button type="button" className="mobile-menu-button" aria-label="Close navigation" onClick={closeMenu}><X size={24} /></button></div>
          {navigation(true)}
        </div>
      </dialog>
    </>
  );
}
