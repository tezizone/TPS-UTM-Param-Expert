import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  ChevronLeft,
  ChevronRight,
  FileBarChart2,
  FileSearch,
  FlaskConical,
  FolderKanban,
  History,
  Info,
  LayoutDashboard,
  LifeBuoy,
  Link2,
  LogOut,
  Menu,
  Moon,
  Plug,
  ServerCog,
  Settings,
  Shield,
  Sun,
  User,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ROLE_LABELS,
  type ApiCallCredentials,
  type AuthMeData,
  type InstallerStatus,
} from './lib/apiClient';
import { AuthGateViews } from './components/AuthGateViews';
import {
  AboutView,
  AdministrationView,
  DashboardHomeView,
  ProfileView,
  SettingsView,
  UnavailableModuleView,
} from './components/AdminSections';
import { SpecInsightsWorkspace } from './components/SpecInsightsWorkspace';
import { ProjectsView } from './components/ProjectsView';
import { CampaignsView } from './components/CampaignsView';
import { TestHistoryView, UtmTesterView } from './components/UtmTesterView';
import { AnalyticsView } from './components/AnalyticsView';
import { IntegrationsView } from './components/IntegrationsView';
import { ReportsView } from './components/ReportsView';
import { AiAssistantView } from './components/AiAssistantView';
import { OperationsView } from './components/OperationsView';
import { HelpGuideView, KnowledgeBaseView } from './components/HelpKnowledgeBaseView';

type NavKey =
  | 'dashboard'
  | 'projects'
  | 'campaigns'
  | 'utm_tester'
  | 'test_history'
  | 'analytics'
  | 'ai_assistant'
  | 'reports'
  | 'integrations'
  | 'operations'
  | 'administration'
  | 'profile'
  | 'settings'
  | 'help'
  | 'knowledge_base'
  | 'about'
  | 'spec_insights';

interface NavEntry {
  id: NavKey;
  label: string;
  icon: typeof LayoutDashboard;
  group: 'core' | 'account';
  unavailableBatch?: string;
  apiPrefix?: string;
  description?: string;
}

const NAV_ENTRIES: readonly NavEntry[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'core' },
  {
    id: 'projects',
    label: 'Projects',
    icon: FolderKanban,
    group: 'core',
  },
  {
    id: 'campaigns',
    label: 'Campaigns & UTM Builder',
    icon: Link2,
    group: 'core',
  },
  {
    id: 'utm_tester',
    label: 'UTM Tester',
    icon: FlaskConical,
    group: 'core',
  },
  {
    id: 'test_history',
    label: 'Test History',
    icon: History,
    group: 'core',
  },
  {
    id: 'analytics',
    label: 'Analytics',
    icon: BarChart3,
    group: 'core',
  },
  {
    id: 'ai_assistant',
    label: 'AI Assistant',
    icon: Bot,
    group: 'core',
  },
  {
    id: 'reports',
    label: 'Reports & Exports',
    icon: FileBarChart2,
    group: 'core',
  },
  {
    id: 'integrations',
    label: 'Integrations',
    icon: Plug,
    group: 'core',
  },
  { id: 'operations', label: 'Hardening & Updates', icon: ServerCog, group: 'core' },
  { id: 'administration', label: 'Administration', icon: Shield, group: 'core' },
  { id: 'spec_insights', label: 'Spec Insights', icon: FileSearch, group: 'core' },
  { id: 'profile', label: 'Profile', icon: User, group: 'account' },
  { id: 'settings', label: 'Settings', icon: Settings, group: 'account' },
  { id: 'help', label: 'Help', icon: LifeBuoy, group: 'account' },
  { id: 'knowledge_base', label: 'Knowledge Base', icon: BookOpen, group: 'account' },
  { id: 'about', label: 'About', icon: Info, group: 'account' },
];

export default function App() {
  const [installerStatus, setInstallerStatus] = useState<InstallerStatus | null>(null);
  const [loadingBoot, setLoadingBoot] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  // Session & CSRF tokens held strictly in React memory (never localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [me, setMe] = useState<AuthMeData | null>(null);

  const [activeNav, setActiveNav] = useState<NavKey>('dashboard');
  const [inspectHistoryRunId, setInspectHistoryRunId] = useState<number | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dateRange, setDateRange] = useState('Last 30 days');

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('tps-spec-theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('tps-spec-theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [darkMode]);

  const fetchInstallerStatus = useCallback(async () => {
    setLoadingBoot(true);
    setBootError(null);
    try {
      const data = await apiRequest<InstallerStatus>('/api/v1/installer/status');
      setInstallerStatus(data);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Unable to reach backend installer status.');
    } finally {
      setLoadingBoot(false);
    }
  }, []);

  useEffect(() => {
    fetchInstallerStatus();
  }, [fetchInstallerStatus]);

  const fetchMe = useCallback(async (token: string, csrf: string) => {
    const data = await apiRequest<AuthMeData>('/api/v1/auth/me', {
      creds: { sessionToken: token, csrfToken: csrf },
    });
    setMe(data);
    setCsrfToken(data.session.csrf_token);
  }, []);

  const handleAuthenticated = async (token: string, csrf: string) => {
    setSessionToken(token);
    setCsrfToken(csrf);
    try {
      await fetchMe(token, csrf);
      if (window.location.pathname === '/admin/login' || window.location.pathname === '/setup') {
        window.history.replaceState({}, '', '/');
      }
    } catch {
      setSessionToken(null);
      setCsrfToken(null);
      setMe(null);
    }
  };

  const handleLogout = async () => {
    if (sessionToken && csrfToken) {
      await apiRequest('/api/v1/auth/logout', {
        method: 'POST',
        creds: { sessionToken, csrfToken },
      }).catch(() => {});
    }
    setSessionToken(null);
    setCsrfToken(null);
    setMe(null);
    window.history.replaceState({}, '', '/admin/login');
  };

  const handleSwitchWorkspace = async (workspaceId: number) => {
    if (!sessionToken || !csrfToken) return;
    try {
      const res = await apiRequest<{ session_token: string; csrf_token: string }>(
        `/api/v1/workspaces/${workspaceId}/switch`,
        {
          method: 'POST',
          creds: { sessionToken, csrfToken },
        }
      );
      setSessionToken(res.session_token);
      setCsrfToken(res.csrf_token);
      await fetchMe(res.session_token, res.csrf_token);
    } catch {
      // Ignore invalid switch
    }
  };

  if (loadingBoot) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3" aria-busy="true">
          <div className="h-8 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
          <div className="h-32 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (bootError || !installerStatus) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 max-w-md text-center space-y-4">
          <h1 className="text-base font-semibold text-slate-900 dark:text-white">
            Application Bootstrap Unavailable
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">{bootError}</p>
          <button
            type="button"
            onClick={fetchInstallerStatus}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white cursor-pointer"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  // Gate unauthenticated users to First-Run Setup or Branded /admin/login
  if (!sessionToken || !me) {
    return (
      <AuthGateViews
        installerStatus={installerStatus}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onAuthenticated={(token, csrf) => handleAuthenticated(token, csrf)}
        onInstallerCompleted={fetchInstallerStatus}
      />
    );
  }

  const creds: ApiCallCredentials = { sessionToken, csrfToken };
  const activeEntry = NAV_ENTRIES.find((n) => n.id === activeNav) || NAV_ENTRIES[0];

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Collapsible Left Navigation Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between transition-all duration-200 lg:static lg:translate-x-0 ${
          sidebarCollapsed ? 'lg:w-18' : 'lg:w-64'
        } w-64 ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          {/* Brand & Collapse Header */}
          <div className="h-15 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
            {!sidebarCollapsed && (
              <span className="font-display font-bold text-sm tracking-tight text-slate-900 dark:text-white truncate">
                TPS-UTM-Param Expert
              </span>
            )}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="hidden lg:inline-flex p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {sidebarCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              aria-label="Close menu"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Nav Items */}
          <nav className="p-2.5 flex-1 overflow-y-auto space-y-0.5" aria-label="Primary navigation">
            {NAV_ENTRIES.filter((n) => n.group === 'core').map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={
                    item.unavailableBatch
                      ? `${item.label} (Unavailable until ${item.unavailableBatch})`
                      : item.label
                  }
                  onClick={() => {
                    setActiveNav(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!sidebarCollapsed && item.unavailableBatch && (
                    <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                      {item.unavailableBatch.replace('Batch ', 'B')}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="my-2 border-t border-slate-200 dark:border-slate-800" />

            {NAV_ENTRIES.filter((n) => n.group === 'account').map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setActiveNav(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        {/* User Footer & Logout */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 shrink-0">
          {!sidebarCollapsed && (
            <div className="px-2 pb-2.5 text-xs">
              <div className="font-medium text-slate-900 dark:text-white truncate">
                {me.user.username}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {ROLE_LABELS[me.active_workspace.role]} · v1.0.0
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Workspace Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar: Breadcrumb + Global Workspace/Date Filters + Theme Toggle */}
        <header className="h-15 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 dark:text-slate-300 cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 dark:text-slate-400 hidden md:inline truncate">
                {me.active_workspace.name}
              </span>
              <span className="text-slate-300 dark:text-slate-600 hidden md:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-white truncate">
                {activeEntry.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label="Active workspace"
              value={me.active_workspace.id}
              onChange={(e) => handleSwitchWorkspace(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 max-w-44 truncate cursor-pointer"
            >
              {me.workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} {ws.is_demo_sandbox ? '(Sandbox)' : ''}
                </option>
              ))}
            </select>

            <select
              aria-label="Global date range filter"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value)}
              className="hidden sm:block px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <option value="Last 7 days">Last 7 days</option>
              <option value="Last 30 days">Last 30 days</option>
              <option value="Last 90 days">Last 90 days</option>
            </select>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Active Viewport Content */}
        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
          {activeNav === 'dashboard' && (
            <DashboardHomeView
              me={me}
              dateRange={dateRange}
              creds={creds}
              onNavigate={(tab) => setActiveNav(tab as NavKey)}
            />
          )}

          {activeNav === 'projects' && <ProjectsView me={me} creds={creds} />}

          {activeNav === 'campaigns' && (
            <CampaignsView
              me={me}
              creds={creds}
              onNavigateProjects={() => setActiveNav('projects')}
            />
          )}

          {activeNav === 'utm_tester' && (
            <UtmTesterView
              me={me}
              creds={creds}
              onOpenHistory={(runId) => {
                setInspectHistoryRunId(runId);
                setActiveNav('test_history');
              }}
              onNavigateProjects={() => setActiveNav('projects')}
            />
          )}

          {activeNav === 'test_history' && (
            <TestHistoryView
              me={me}
              creds={creds}
              initialRunId={inspectHistoryRunId}
              onOpenTester={() => setActiveNav('utm_tester')}
            />
          )}

          {activeNav === 'analytics' && (
            <AnalyticsView me={me} creds={creds} globalDateRange={dateRange} />
          )}

          {activeNav === 'ai_assistant' && <AiAssistantView me={me} creds={creds} />}

          {activeNav === 'reports' && (
            <ReportsView me={me} creds={creds} globalDateRange={dateRange} />
          )}

          {activeNav === 'integrations' && <IntegrationsView me={me} creds={creds} />}

          {activeNav === 'operations' && <OperationsView me={me} creds={creds} />}

          {activeNav === 'administration' && (
            <AdministrationView
              me={me}
              creds={creds}
              onWorkspaceCreated={() => fetchMe(sessionToken, csrfToken!)}
            />
          )}

          {activeNav === 'profile' && (
            <ProfileView
              me={me}
              creds={creds}
              onSessionRotated={(newToken, newCsrf) => {
                setSessionToken(newToken);
                setCsrfToken(newCsrf);
                fetchMe(newToken, newCsrf);
              }}
              onRefreshMe={() => fetchMe(sessionToken, csrfToken!)}
            />
          )}

          {activeNav === 'settings' && (
            <SettingsView
              me={me}
              creds={creds}
              onUpdated={() => fetchMe(sessionToken, csrfToken!)}
            />
          )}

          {activeNav === 'help' && (
            <HelpGuideView
              me={me}
              onNavigate={(tab) => setActiveNav(tab as NavKey)}
            />
          )}

          {activeNav === 'knowledge_base' && (
            <KnowledgeBaseView
              onNavigate={(tab) => setActiveNav(tab as NavKey)}
            />
          )}

          {activeNav === 'about' && <AboutView me={me} />}

          {activeNav === 'spec_insights' && <SpecInsightsWorkspace />}

          {activeEntry.unavailableBatch && (
            <UnavailableModuleView
              title={activeEntry.label}
              scheduledBatch={activeEntry.unavailableBatch}
              apiPrefix={activeEntry.apiPrefix || '/api/v1'}
              description={activeEntry.description || ''}
            />
          )}
        </main>
      </div>
    </div>
  );
}
