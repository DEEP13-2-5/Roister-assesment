import Link from "next/link";
import { LayoutList, PlusCircle } from "lucide-react";

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <aside className="w-56 shrink-0 border-r border-slate-200 bg-white flex flex-col">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <Link href="/" className="text-xl font-bold tracking-tight text-slate-900">
            roister
          </Link>
        </div>
        <nav className="p-3 space-y-1 flex-1">
          <Link
            href="/"
            className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors"
          >
            <LayoutList className="w-4 h-4 text-slate-500" />
            Campaigns
          </Link>
          <Link
            href="/campaigns/new"
            className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors"
          >
            <PlusCircle className="w-4 h-4 text-slate-500" />
            New Campaign
          </Link>
        </nav>
        <div className="p-4 border-t border-slate-200 text-xs text-slate-400">
          Lead Qualification Pipeline
        </div>
      </aside>
      <main className="flex-1 min-w-0 p-6 md:p-8">{children}</main>
    </div>
  );
}
