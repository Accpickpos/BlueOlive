"use client";

import { useState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuthContext } from "@/lib/AuthContext";
import { ChevronDown, PanelLeftClose, PanelLeftOpen, UserCog, X } from "lucide-react";
import { useBranding } from "@/lib/branding";
import BrandMark from "@/components/BrandMark";
import { menuConfig, isNavPathHidden, navPath, type NavItem } from "@/lib/navigation";

export default function Sidebar({ isMobileOpen = false, onMobileClose }: { isMobileOpen?: boolean; onMobileClose?: () => void }) {
  const pathname = usePathname();
  const { hasAddon, stockConsolidationEnabled } = useAuthContext();
  const { brandName, hiddenNavItems } = useBranding();
  const [openDropdowns, setOpenDropdowns] = useState<{ [key: string]: boolean }>({});
  const [mounted, setMounted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const toggleDropdown = (name: string) => {
    if (collapsed) {
      setCollapsed(false);
      setOpenDropdowns((prev) => ({ ...prev, [name]: true }));
      return;
    }
    setOpenDropdowns((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const hasAccess = (menu: NavItem) => {
    if (menu.addon && !hasAddon(menu.addon)) return false;
    if (menu.type === "link" && menu.feature === "stock_consolidation" && !stockConsolidationEnabled) return false;
    if (isNavPathHidden(navPath(menu), hiddenNavItems)) return false;
    return true;
  };

  // ================== RENDER MENU ==================
  const renderMenu = (menu: NavItem, depth = 0): ReactNode => {
    if (!hasAccess(menu)) return null;

    if (menu.type === "link") {
      return (
        <Link
          key={menu.name}
          href={menu.href}
          title={collapsed && depth === 0 ? menu.name : undefined}
          className={`group flex items-center gap-3 rounded-lg transition-all duration-150 relative
            ${collapsed && depth === 0 ? "justify-center px-0 py-3" : "px-3 py-2.5"}
            ${pathname === menu.href
              ? "bg-blue-50 text-blue-700 font-semibold"
              : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
            }`}
          style={!collapsed ? { paddingLeft: `${depth * 14 + 12}px` } : undefined}
        >
          {menu.icon && (
            <menu.icon
              className={`shrink-0 transition-colors
                ${pathname === menu.href ? "text-blue-600" : "text-gray-400 group-hover:text-gray-600"}
                ${depth === 0 ? "h-5 w-5" : "h-4 w-4"}`}
            />
          )}
          {(!collapsed || depth > 0) && (
            <span className={`truncate leading-tight ${depth === 0 ? "text-sm" : "text-xs"}`}>
              {menu.name}
            </span>
          )}
          {/* Active indicator bar */}
          {pathname === menu.href && (
            <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-blue-500 rounded-r-full" />
          )}
        </Link>
      );
    }

    if (menu.type === "dropdown" || menu.type === "nested") {
      const filteredChildren = menu.children.filter(hasAccess);
      if (!filteredChildren.length) return null;
      const isActive = pathname.startsWith(menu.base);
      const isOpen = openDropdowns[menu.name];

      return (
        <div key={menu.name}>
          <button
            onClick={() => toggleDropdown(menu.name)}
            title={collapsed && depth === 0 ? menu.name : undefined}
            className={`group flex items-center w-full rounded-lg transition-all duration-150 relative
              ${collapsed && depth === 0 ? "justify-center px-0 py-3" : "px-3 gap-3"}
              ${menu.type === "dropdown" ? "py-2.5" : "py-2"}
              ${isActive ? "bg-blue-50 text-blue-700 font-semibold" : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"}`}
            style={!collapsed ? { paddingLeft: `${depth * 14 + 12}px` } : undefined}
          >
            {/* Active indicator */}
            {isActive && (
              <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-blue-500 rounded-r-full" />
            )}
            {menu.icon && (
              <menu.icon
                className={`shrink-0 transition-colors
                  ${isActive ? "text-blue-600" : "text-gray-400 group-hover:text-gray-600"}
                  ${depth === 0 ? "h-5 w-5" : "h-4 w-4"}`}
              />
            )}
            {(!collapsed || depth > 0) && (
              <>
                <span className={`flex-1 text-left truncate leading-tight ${depth === 0 ? "text-sm" : "text-xs"}`}>
                  {menu.name}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
                />
              </>
            )}
          </button>

          {(!collapsed || depth > 0) && (
            <div
              className={`flex flex-col gap-0.5 overflow-hidden transition-all duration-200 ease-in-out ${
                isOpen ? "max-h-[1000px] opacity-100 mt-0.5" : "max-h-0 opacity-0"
              }`}
            >
              {/* Subtle left border for nested groups */}
              <div className="ml-5 pl-3 border-l border-gray-100 flex flex-col gap-0.5">
                {filteredChildren.map((child) => renderMenu(child, depth + 1))}
              </div>
            </div>
          )}
        </div>
      );
    }
  };

  return (
    <>
      {/* Mobile overlay backdrop */}
      {isMobileOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-30 md:hidden"
          onClick={onMobileClose}
        />
      )}
      {/* Sidebar */}
      <aside
        className={`relative flex flex-col h-screen bg-white border-r border-gray-100 shadow-sm transition-all duration-300 ease-in-out shrink-0
          ${collapsed ? "w-16" : "w-64"}
          ${isMobileOpen 
            ? "fixed inset-y-0 left-0 z-40 transform-none" 
            : "hidden md:flex md:translate-x-0 -translate-x-full"}`}
      >
        {/* Toggle button — sits on the right edge */}
        <button
          onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="absolute -right-3 top-6 z-20 flex items-center justify-center w-6 h-6 rounded-full bg-white border border-gray-200 shadow-sm text-gray-500 hover:text-blue-600 hover:border-blue-300 hover:shadow-md transition-all duration-150 hidden md:flex"
        >
          {collapsed
            ? <PanelLeftOpen className="h-3 w-3" />
            : <PanelLeftClose className="h-3 w-3" />
          }
        </button>

        {/* Mobile close button */}
        {isMobileOpen && (
          <button
            onClick={onMobileClose}
            aria-label="Close sidebar"
            className="absolute top-4 right-4 z-50 p-1 rounded-md bg-gray-100 text-gray-600 hover:bg-gray-200 md:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        )}

        {/* Logo */}
        <div className={`flex items-center h-16 border-b border-gray-100 shrink-0 transition-all duration-300 ${collapsed ? "justify-center px-0" : "px-5 gap-3"}`}>
          <Link href="/dashboard" className="flex items-center gap-2.5 min-w-0" title={brandName}>
            <BrandMark size="md" />
            {!collapsed && (
              <span className="text-base font-bold text-gray-900 tracking-tight truncate">{brandName}</span>
            )}
          </Link>
        </div>

        {/* Scrollable nav */}
        {mounted && (
          <nav className="flex-1 overflow-y-auto overflow-x-hidden py-3 px-2 flex flex-col gap-0.5 scrollbar-thin scrollbar-thumb-gray-200 scrollbar-track-transparent">
            {menuConfig.map((menu) => renderMenu(menu))}
          </nav>
        )}

        {/* Bottom user hint when collapsed */}
        {collapsed && (
          <div className="shrink-0 h-12 border-t border-gray-100 flex items-center justify-center">
            <div className="w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center text-gray-400">
              <UserCog className="h-4 w-4" />
            </div>
          </div>
        )}
      </aside>
    </>
  );
}