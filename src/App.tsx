import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ExternalLink,
  LayoutDashboard,
  List,
  Menu,
  Moon,
  Palette,
  RefreshCw,
  Settings as SettingsIcon,
  Sun,
  X,
} from 'lucide-react';
import {
  AppSettings,
  BudgetRatio,
  DEFAULT_BUDGET_RATIO,
  NewTransactionInput,
  SheetMetadata,
  Transaction,
} from './types/finance';
import {
  computeMonthlySummary,
  formatCurrency,
  getCurrentYearMonth,
  getWeekInfoForDate,
  shiftYearMonth,
} from './lib/budgetMath';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/firebaseAuth';
import {
  appendTransaction,
  AuthExpiredError,
  deleteTransactionRow,
  findOrCreateTrackerSpreadsheet,
  loadSheetData,
  migrateLegacySheetTo8Columns,
  sanitizeSpreadsheetUrl,
  saveSettingsToSheet,
  SheetNotFoundError,
  updateTransactionRow,
} from './lib/googleSheets';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { QuickLogForm } from './components/QuickLogForm';
import { BudgetRuleSection } from './components/BudgetRuleSection';
import { MonthlySummarySection } from './components/MonthlySummarySection';
import { TransactionLedger } from './components/TransactionLedger';
import { SettingsView } from './components/SettingsView';
import { ConfirmModal } from './components/ConfirmModal';
import {
  applyVisualTheme,
  loadSavedVisualTheme,
  VISUAL_THEMES,
  VisualThemeId,
} from './lib/themes';

type AppPage = 'dashboard' | 'transactions' | 'settings';

type PendingConfirm =
  | { kind: 'edit'; existing: Transaction; updated: NewTransactionInput }
  | { kind: 'delete'; transaction: Transaction }
  | { kind: 'settings'; nextSettings: AppSettings }
  | { kind: 'migrate' }
  | null;

const THEME_STORAGE_KEY = 'weekledger-theme';
const RATIO_STORAGE_KEY = 'weekledger-budget-ratio';
const DATA_CACHE_PREFIX = 'weekledger-data-cache-';

interface CachedSheetSnapshot {
  sheetMeta: SheetMetadata | null;
  transactions: Transaction[];
  settings: AppSettings;
  lastSyncedAt?: number;
}

function formatLastSynced(ts: number | null): string | null {
  if (!ts || !Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function loadInitialRatio(): BudgetRatio {
  try {
    const raw = localStorage.getItem(RATIO_STORAGE_KEY);
    if (!raw) return DEFAULT_BUDGET_RATIO;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.needs === 'number' &&
      typeof parsed?.wants === 'number' &&
      typeof parsed?.savings === 'number' &&
      parsed.needs + parsed.wants + parsed.savings === 100
    ) {
      return parsed;
    }
  } catch {
    // ignore storage parse error
  }
  return DEFAULT_BUDGET_RATIO;
}

function readLocalSnapshot(uid: string): CachedSheetSnapshot | null {
  try {
    const raw = localStorage.getItem(`${DATA_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSheetSnapshot>;
    if (!Array.isArray(parsed?.transactions) || !parsed?.settings) {
      return null;
    }
    const rawMeta = parsed.sheetMeta;
    const meta =
      rawMeta &&
      typeof rawMeta.spreadsheetId === 'string' &&
      rawMeta.spreadsheetId.trim().length > 0
        ? {
            ...rawMeta,
            spreadsheetUrl: sanitizeSpreadsheetUrl(
              rawMeta.spreadsheetUrl,
              rawMeta.spreadsheetId
            ),
          }
        : null;
    return {
      sheetMeta: meta,
      transactions: parsed.transactions,
      settings: parsed.settings,
      lastSyncedAt:
        typeof parsed.lastSyncedAt === 'number' &&
        Number.isFinite(parsed.lastSyncedAt)
          ? parsed.lastSyncedAt
          : undefined,
    };
  } catch {
    return null;
  }
}

function writeLocalSnapshot(uid: string, snapshot: CachedSheetSnapshot) {
  try {
    localStorage.setItem(`${DATA_CACHE_PREFIX}${uid}`, JSON.stringify(snapshot));
  } catch {
    // ignore quota errors
  }
}

function clearLocalSnapshot(uid: string) {
  try {
    localStorage.removeItem(`${DATA_CACHE_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() =>
    document.documentElement.classList.contains('dark')
  );
  const [visualTheme, setVisualTheme] = useState<VisualThemeId>(
    loadSavedVisualTheme
  );
  const [budgetRatio, setBudgetRatio] = useState<BudgetRatio>(loadInitialRatio);

  const [user, setUser] = useState<User | null>(null);
  const [needsSheetSyncAuth, setNeedsSheetSyncAuth] = useState<boolean>(false);
  const [authInitialized, setAuthInitialized] = useState<boolean>(false);
  const [isLoggingIn, setIsLoggingIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [sheetMeta, setSheetMeta] = useState<SheetMetadata | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    currencyCode: 'USD',
    currencySymbol: '$',
  });

  const [isLoadingSheet, setIsLoadingSheet] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [activePage, setActivePage] = useState<AppPage>('dashboard');
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [themePickerOpen, setThemePickerOpen] = useState<boolean>(false);

  const currentYearMonth = getCurrentYearMonth();
  const [summaryMonth, setSummaryMonth] = useState<string>(currentYearMonth);

  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);
  const [isConfirmingAction, setIsConfirmingAction] = useState<boolean>(false);

  const logFormRef = useRef<HTMLDivElement | null>(null);
  const sheetMetaRef = useRef<SheetMetadata | null>(null);

  useEffect(() => {
    sheetMetaRef.current = sheetMeta;
  }, [sheetMeta]);

  const toggleTheme = () => {
    setIsDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle('dark', next);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next ? 'dark' : 'light');
      } catch {
        // ignore storage error
      }
      return next;
    });
  };

  const handleSelectVisualTheme = (nextTheme: VisualThemeId) => {
    setVisualTheme(nextTheme);
    applyVisualTheme(nextTheme);
  };

  const handleChangeRatio = (next: BudgetRatio) => {
    setBudgetRatio(next);
    try {
      localStorage.setItem(RATIO_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage error
    }
  };

  const bootstrapAndLoadSheet = useCallback(
    async (
      token: string,
      uid: string,
      knownMeta?: SheetMetadata | null
    ) => {
      setIsLoadingSheet(true);
      setSyncError(null);
      try {
        let meta = knownMeta ?? sheetMetaRef.current;
        let data: { transactions: Transaction[]; settings: AppSettings };

        if (meta?.spreadsheetId) {
          // Fast-path: 1 direct Sheets batchGet call instead of 4+ sequential Drive/tab calls
          try {
            data = await loadSheetData(
              token,
              meta.spreadsheetId,
              meta.schemaVersion
            );
          } catch (fastErr) {
            if (fastErr instanceof SheetNotFoundError) {
              meta = await findOrCreateTrackerSpreadsheet(token);
              data = await loadSheetData(
                token,
                meta.spreadsheetId,
                meta.schemaVersion
              );
            } else {
              throw fastErr;
            }
          }
        } else {
          meta = await findOrCreateTrackerSpreadsheet(token);
          data = await loadSheetData(
            token,
            meta.spreadsheetId,
            meta.schemaVersion
          );
        }

        const syncedTs = Date.now();
        sheetMetaRef.current = meta;
        setSheetMeta(meta);
        setTransactions(data.transactions);
        setSettings(data.settings);
        setLastSyncedAt(syncedTs);
        setNeedsSheetSyncAuth(false);
        writeLocalSnapshot(uid, {
          sheetMeta: meta,
          transactions: data.transactions,
          settings: data.settings,
          lastSyncedAt: syncedTs,
        });
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          clearAccessToken();
          setNeedsSheetSyncAuth(true);
        } else {
          setSyncError(
            err instanceof Error
              ? err.message
              : 'Unable to load your Google Sheet right now.'
          );
        }
      } finally {
        setIsLoadingSheet(false);
      }
    },
    []
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (authedUser, token) => {
        setUser(authedUser);
        setNeedsSheetSyncAuth(false);
        setAuthInitialized(true);
        const cached = readLocalSnapshot(authedUser.uid);
        if (cached) {
          sheetMetaRef.current = cached.sheetMeta;
          setSheetMeta(cached.sheetMeta);
          setTransactions(cached.transactions);
          setSettings(cached.settings);
          setLastSyncedAt(cached.lastSyncedAt ?? null);
        }
        void bootstrapAndLoadSheet(
          token,
          authedUser.uid,
          cached?.sheetMeta ?? null
        );
      },
      (maybeUser) => {
        setUser(maybeUser);
        setAuthInitialized(true);
        if (maybeUser) {
          // User login is saved via Firebase persistence! Restore non-token local snapshot immediately.
          const cached = readLocalSnapshot(maybeUser.uid);
          if (cached) {
            sheetMetaRef.current = cached.sheetMeta;
            setSheetMeta(cached.sheetMeta);
            setTransactions(cached.transactions);
            setSettings(cached.settings);
            setLastSyncedAt(cached.lastSyncedAt ?? null);
          }
          setNeedsSheetSyncAuth(true);
        } else {
          setNeedsSheetSyncAuth(false);
          setLastSyncedAt(null);
        }
      }
    );
    return () => unsubscribe();
  }, [bootstrapAndLoadSheet]);

  useEffect(() => {
    if (!menuOpen) {
      setThemePickerOpen(false);
      return;
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [menuOpen]);

  /**
   * Ensures we have a live in-memory Google Workspace access token.
   * If the user is already signed in (persisted across reload), seamlessly refreshes
   * with login_hint so they don't hit a full login wall.
   */
  const ensureLiveToken = async (): Promise<{
    token: string;
    uid: string;
    meta: SheetMetadata;
  } | null> => {
    const existingToken = getAccessToken();
    const knownMeta = sheetMetaRef.current;

    if (existingToken && user) {
      if (knownMeta) {
        return { token: existingToken, uid: user.uid, meta: knownMeta };
      }
      setIsLoadingSheet(true);
      setSyncError(null);
      try {
        const meta = await findOrCreateTrackerSpreadsheet(existingToken);
        sheetMetaRef.current = meta;
        setSheetMeta(meta);
        return { token: existingToken, uid: user.uid, meta };
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          clearAccessToken();
          setNeedsSheetSyncAuth(true);
        } else {
          setSyncError(
            err instanceof Error
              ? err.message
              : 'Unable to locate your Google Sheet.'
          );
          return null;
        }
      } finally {
        setIsLoadingSheet(false);
      }
    }

    if (isLoggingIn) return null;

    setIsLoggingIn(true);
    setAuthError(null);
    setSyncError(null);
    try {
      const result = await googleSignIn({
        loginHint: user?.email ?? null,
        forceAccountSelect: !user,
      });
      if (!result) return null;

      setUser(result.user);
      setNeedsSheetSyncAuth(false);

      let activeMeta = sheetMetaRef.current;
      if (!activeMeta) {
        activeMeta = await findOrCreateTrackerSpreadsheet(result.accessToken);
        sheetMetaRef.current = activeMeta;
        setSheetMeta(activeMeta);
      }

      return {
        token: result.accessToken,
        uid: result.user.uid,
        meta: activeMeta,
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Google Sign-In was cancelled.';
      setSyncError(message);
      return null;
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleInitialLogin = async () => {
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    setAuthError(null);
    setSyncError(null);
    try {
      const result = await googleSignIn({ forceAccountSelect: true });
      if (result) {
        setUser(result.user);
        setNeedsSheetSyncAuth(false);
        await bootstrapAndLoadSheet(result.accessToken, result.user.uid);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Google Sign-In was cancelled.';
      setAuthError(message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    if (user) {
      clearLocalSnapshot(user.uid);
    }
    await logout();
    sheetMetaRef.current = null;
    setUser(null);
    setNeedsSheetSyncAuth(false);
    setSheetMeta(null);
    setTransactions([]);
    setLastSyncedAt(null);
    setEditingTx(null);
    setActivePage('dashboard');
    setMenuOpen(false);
  };

  const refreshFromSheet = async () => {
    if (isLoggingIn || isLoadingSheet) return;
    const session = await ensureLiveToken();
    if (!session) return;
    await bootstrapAndLoadSheet(session.token, session.uid, session.meta);
  };

  const handleCreateTransaction = async (
    input: NewTransactionInput
  ): Promise<boolean> => {
    if (isSubmitting || isLoggingIn) return false;
    setIsSubmitting(true);
    setSyncError(null);
    try {
      const session = await ensureLiveToken();
      if (!session) return false;

      await appendTransaction(
        session.token,
        session.meta.spreadsheetId,
        session.meta.schemaVersion,
        input
      );
      const data = await loadSheetData(
        session.token,
        session.meta.spreadsheetId,
        session.meta.schemaVersion
      );
      const syncedTs = Date.now();
      setTransactions(data.transactions);
      setSettings(data.settings);
      setLastSyncedAt(syncedTs);
      writeLocalSnapshot(session.uid, {
        sheetMeta: session.meta,
        transactions: data.transactions,
        settings: data.settings,
        lastSyncedAt: syncedTs,
      });

      const weekInfo = getWeekInfoForDate(input.date);
      if (weekInfo.yearMonth !== summaryMonth) {
        setSummaryMonth(weekInfo.yearMonth);
      }
      return true;
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        clearAccessToken();
        setNeedsSheetSyncAuth(true);
      }
      setSyncError(
        err instanceof Error
          ? err.message
          : 'Could not save entry to Google Sheets.'
      );
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleExecutePendingConfirm = async () => {
    if (!pendingConfirm) return;
    const session = await ensureLiveToken();
    if (!session) {
      setPendingConfirm(null);
      return;
    }

    setIsConfirmingAction(true);
    setSyncError(null);
    try {
      if (pendingConfirm.kind === 'edit') {
        await updateTransactionRow(
          session.token,
          session.meta.spreadsheetId,
          session.meta.schemaVersion,
          pendingConfirm.existing,
          pendingConfirm.updated
        );
        setEditingTx(null);
      } else if (pendingConfirm.kind === 'delete') {
        await deleteTransactionRow(
          session.token,
          session.meta.spreadsheetId,
          session.meta.transactionsSheetId,
          pendingConfirm.transaction.rowNumber
        );
        if (editingTx?.id === pendingConfirm.transaction.id) {
          setEditingTx(null);
        }
      } else if (pendingConfirm.kind === 'settings') {
        await saveSettingsToSheet(
          session.token,
          session.meta.spreadsheetId,
          pendingConfirm.nextSettings
        );
        const syncedTs = Date.now();
        setSettings(pendingConfirm.nextSettings);
        setLastSyncedAt(syncedTs);
        writeLocalSnapshot(session.uid, {
          sheetMeta: session.meta,
          transactions,
          settings: pendingConfirm.nextSettings,
          lastSyncedAt: syncedTs,
        });
      } else if (pendingConfirm.kind === 'migrate') {
        await migrateLegacySheetTo8Columns(
          session.token,
          session.meta.spreadsheetId,
          transactions
        );
        const updatedMeta: SheetMetadata = {
          ...session.meta,
          schemaVersion: 'v2-8col',
        };
        sheetMetaRef.current = updatedMeta;
        setSheetMeta(updatedMeta);
        const data = await loadSheetData(
          session.token,
          updatedMeta.spreadsheetId,
          'v2-8col'
        );
        const syncedTs = Date.now();
        setTransactions(data.transactions);
        setLastSyncedAt(syncedTs);
        writeLocalSnapshot(session.uid, {
          sheetMeta: updatedMeta,
          transactions: data.transactions,
          settings: data.settings,
          lastSyncedAt: syncedTs,
        });
      }

      if (
        pendingConfirm.kind !== 'settings' &&
        pendingConfirm.kind !== 'migrate'
      ) {
        const data = await loadSheetData(
          session.token,
          session.meta.spreadsheetId,
          session.meta.schemaVersion
        );
        const syncedTs = Date.now();
        setTransactions(data.transactions);
        setLastSyncedAt(syncedTs);
        writeLocalSnapshot(session.uid, {
          sheetMeta: session.meta,
          transactions: data.transactions,
          settings: data.settings,
          lastSyncedAt: syncedTs,
        });
      }
      setPendingConfirm(null);
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        clearAccessToken();
        setNeedsSheetSyncAuth(true);
      }
      setSyncError(
        err instanceof Error ? err.message : 'Failed to update Google Sheets.'
      );
      setPendingConfirm(null);
    } finally {
      setIsConfirmingAction(false);
    }
  };

  const currentMonthSummary = useMemo(
    () =>
      computeMonthlySummary(transactions, currentYearMonth, budgetRatio),
    [transactions, currentYearMonth, budgetRatio]
  );

  const selectedMonthSummary = useMemo(
    () => computeMonthlySummary(transactions, summaryMonth, budgetRatio),
    [transactions, summaryMonth, budgetRatio]
  );

  const handleStartEdit = (tx: Transaction) => {
    setEditingTx(tx);
    setActivePage('dashboard');
    setMenuOpen(false);
    setTimeout(() => {
      logFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const displayName =
    user?.displayName?.trim() ||
    user?.email?.split('@')[0] ||
    'Student';

  if (!authInitialized) {
    return (
      <div className="min-h-screen wl-canvas flex items-center justify-center p-6">
        <div className="text-sm wl-text-muted">Initializing session...</div>
      </div>
    );
  }

  // Only show Sign-In screen when user is truly signed out (user === null)
  if (!user) {
    return (
      <div className="min-h-screen wl-canvas flex flex-col">
        <header className="w-full wl-header px-4 sm:px-8 h-14 flex items-center justify-between gap-3">
          <span className="text-lg font-bold tracking-tight wl-text whitespace-nowrap">
            WeekLedger
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl wl-nav-inactive transition-colors"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <div className="hidden sm:block">
              <GoogleSignInButton
                onClick={handleInitialLogin}
                disabled={isLoggingIn}
                label={isLoggingIn ? 'Connecting...' : 'Sign in with Google'}
              />
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-10 sm:py-16">
          <div className="w-full max-w-xl wl-card p-6 sm:p-10">
            <p className="text-xs font-semibold wl-accent-text">
              Google Sheets Student Expense Tracker
            </p>
            <h1 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight wl-text text-balance">
              Simple expense logging, stored cleanly in Google Sheets.
            </h1>
            <p className="mt-3 text-sm sm:text-base wl-text-muted leading-relaxed">
              Log your weekly home allowance, bank salary, and daily expenses in
              seconds. Every row is written cleanly to your Google Sheet with
              automatic Sunday-start week numbers.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                onClick={handleInitialLogin}
                disabled={isLoggingIn}
                label={isLoggingIn ? 'Connecting...' : 'Sign in with Google'}
              />
            </div>

            {authError && (
              <p
                role="alert"
                className="mt-4 text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 rounded-xl px-3.5 py-2.5"
              >
                {authError}
              </p>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden wl-canvas pb-12">
      {/* Minimal Top Bar: App Name on left + Theme toggle & 3-line Menu Button on right */}
      <header className="sticky top-0 z-30 wl-header backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setActivePage('dashboard');
              setMenuOpen(false);
            }}
            className="text-lg font-bold tracking-tight wl-text whitespace-nowrap focus-visible:outline-2 focus-visible:outline-emerald-600 rounded"
          >
            WeekLedger
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl wl-nav-inactive transition-colors focus-visible:outline-2 focus-visible:outline-emerald-600"
            >
              {isDark ? (
                <Sun className="w-[18px] h-[18px]" aria-hidden="true" />
              ) : (
                <Moon className="w-[18px] h-[18px]" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl wl-nav-inactive transition-colors focus-visible:outline-2 focus-visible:outline-emerald-600"
            >
              {menuOpen ? (
                <X className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Menu className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* 3-line Action Bar (Dashboard, Transactions, Settings, Themes, Open Sheets) */}
        {menuOpen && (
          <div className="border-t wl-dropdown-bar shadow-sm">
            <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setActivePage('dashboard');
                  setMenuOpen(false);
                }}
                className={`min-h-[44px] px-3.5 py-2 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                  activePage === 'dashboard'
                    ? 'wl-nav-active'
                    : 'wl-nav-inactive'
                }`}
              >
                <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
                <span>Dashboard</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActivePage('transactions');
                  setMenuOpen(false);
                }}
                className={`min-h-[44px] px-3.5 py-2 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                  activePage === 'transactions'
                    ? 'wl-nav-active'
                    : 'wl-nav-inactive'
                }`}
              >
                <List className="w-4 h-4" aria-hidden="true" />
                <span>Transactions</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActivePage('settings');
                  setMenuOpen(false);
                }}
                className={`min-h-[44px] px-3.5 py-2 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                  activePage === 'settings'
                    ? 'wl-nav-active'
                    : 'wl-nav-inactive'
                }`}
              >
                <SettingsIcon className="w-4 h-4" aria-hidden="true" />
                <span>Settings</span>
              </button>

              <button
                type="button"
                onClick={() => setThemePickerOpen((prev) => !prev)}
                aria-expanded={themePickerOpen}
                className={`min-h-[44px] px-3.5 py-2 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                  themePickerOpen ? 'wl-nav-active' : 'wl-nav-inactive'
                }`}
              >
                <Palette className="w-4 h-4" aria-hidden="true" />
                <span>Themes</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${
                    themePickerOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {sheetMeta && (
                <a
                  href={sheetMeta.spreadsheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setMenuOpen(false)}
                  className="min-h-[44px] px-4 py-2 text-sm font-semibold wl-btn-primary inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <span>Open Sheets</span>
                  <ExternalLink className="w-4 h-4" aria-hidden="true" />
                </a>
              )}
            </div>

            {/* Inline Theme Picker inside the 3-line Menu Bar (No extra page) */}
            {themePickerOpen && (
              <div className="border-t wl-divider">
                <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <span className="text-xs font-medium wl-text-muted whitespace-nowrap">
                    Choose Theme
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="App visual themes"
                    className="flex flex-wrap items-center gap-2"
                  >
                    {VISUAL_THEMES.map((option) => {
                      const isSelected = visualTheme === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => handleSelectVisualTheme(option.id)}
                          className={`min-h-[40px] px-3 py-1.5 text-xs font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                            isSelected
                              ? 'wl-nav-active ring-1 ring-current/25'
                              : 'wl-btn-secondary'
                          }`}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 16 16"
                            className="shrink-0 rounded-full border border-black/15 dark:border-white/20"
                            aria-hidden="true"
                          >
                            <rect
                              x="0"
                              y="0"
                              width="8"
                              height="16"
                              fill={option.swatchPrimary}
                            />
                            <rect
                              x="8"
                              y="0"
                              width="8"
                              height="16"
                              fill={option.swatchAccent}
                            />
                          </svg>
                          <span>{option.label}</span>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </header>

      <main className="max-w-5xl mx-auto px-3.5 sm:px-6 pt-5 sm:pt-6 space-y-5 sm:space-y-6 min-w-0">
        {/* Non-blocking Sheet Sync Prompt after page reload (login itself stays saved!) */}
        {needsSheetSyncAuth && (
          <div className="wl-card px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs sm:text-sm wl-text-muted min-w-0">
              <span className="font-semibold wl-text">
                Signed in as {user.email}.
              </span>{' '}
              {formatLastSynced(lastSyncedAt)
                ? `Showing cached data (${formatLastSynced(lastSyncedAt)}). `
                : ''}
              Tap Sync Sheet to fetch latest Google Sheets updates (or log a new
              entry directly to reconnect automatically).
            </div>
            <button
              type="button"
              onClick={refreshFromSheet}
              disabled={isLoggingIn || isLoadingSheet}
              className="min-h-[40px] px-3.5 py-1.5 text-xs font-semibold wl-btn-primary inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-auto disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  isLoggingIn || isLoadingSheet ? 'animate-spin' : ''
                }`}
              />
              <span>
                {isLoggingIn || isLoadingSheet ? 'Syncing...' : 'Sync Sheet'}
              </span>
            </button>
          </div>
        )}

        {/* Global Sync Error Banner */}
        {syncError && (
          <div
            role="alert"
            className="bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm text-rose-700 dark:text-rose-300"
          >
            <span className="min-w-0 break-words">{syncError}</span>
            <button
              type="button"
              onClick={refreshFromSheet}
              disabled={isLoggingIn || isLoadingSheet}
              className="min-h-[36px] px-3 py-1 text-xs font-medium bg-white dark:bg-zinc-900 border border-rose-200 dark:border-rose-800 rounded-lg hover:bg-rose-100/50 dark:hover:bg-rose-900/40 transition-colors shrink-0 disabled:opacity-60"
            >
              {isLoggingIn || isLoadingSheet ? 'Retrying...' : 'Retry Sync'}
            </button>
          </div>
        )}

        {/* Legacy 10-column migration prompt if old sheet has rows */}
        {sheetMeta?.schemaVersion === 'v1-10col' &&
          transactions.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-2xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-950 dark:text-amber-200">
              <div className="min-w-0">
                <p className="font-medium">
                  Update spreadsheet columns to the new 8-column format?
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-300/80 mt-0.5">
                  Your sheet currently uses the older 10-column headers. Upgrade
                  safely to ID, Date, Week Num, Income Amount, Type, Expense
                  Amount, Type, Note.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirm({ kind: 'migrate' })}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                Upgrade Sheet Columns
              </button>
            </div>
          )}

        {/* PAGE 1: DASHBOARD */}
        {activePage === 'dashboard' && (
          <>
            {/* Welcome + Quick Current Month Summary */}
            <section className="min-w-0 wl-card p-4 sm:p-6">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight wl-text break-words">
                Welcome, {displayName}
              </h1>
              <p className="mt-1 text-xs sm:text-sm wl-text-muted">
                Quick summary for {currentMonthSummary.monthLabel}
                {formatLastSynced(lastSyncedAt)
                  ? ` · Synced ${formatLastSynced(lastSyncedAt)}`
                  : ''}
              </p>

              <div className="mt-4 pt-4 border-t wl-divider grid grid-cols-1 sm:grid-cols-3 gap-4 min-w-0">
                <div className="min-w-0">
                  <span className="text-xs font-medium wl-text-muted">
                    Total Income
                  </span>
                  <div className="mt-1 text-2xl font-bold tracking-tight tabular-nums wl-accent-text">
                    {formatCurrency(
                      currentMonthSummary.monthIncome,
                      settings.currencySymbol
                    )}
                  </div>
                  <div className="mt-0.5 text-xs wl-text-muted tabular-nums">
                    Home{' '}
                    {formatCurrency(
                      currentMonthSummary.monthHomeAllowance,
                      settings.currencySymbol
                    )}{' '}
                    · Bank{' '}
                    {formatCurrency(
                      currentMonthSummary.monthDigitalSalary,
                      settings.currencySymbol
                    )}
                  </div>
                </div>

                <div className="min-w-0">
                  <span className="text-xs font-medium wl-text-muted">
                    Total Spend
                  </span>
                  <div className="mt-1 text-2xl font-bold tracking-tight tabular-nums wl-text">
                    {formatCurrency(
                      currentMonthSummary.monthExpenses,
                      settings.currencySymbol
                    )}
                  </div>
                  <div className="mt-0.5 text-xs wl-text-muted tabular-nums">
                    Needs{' '}
                    {formatCurrency(
                      currentMonthSummary.monthNeedsSpend,
                      settings.currencySymbol
                    )}{' '}
                    · Wants{' '}
                    {formatCurrency(
                      currentMonthSummary.monthWantsSpend,
                      settings.currencySymbol
                    )}
                  </div>
                </div>

                <div className="min-w-0">
                  <span className="text-xs font-medium wl-text-muted">
                    Balance Left
                  </span>
                  <div
                    className={`mt-1 text-2xl font-bold tracking-tight tabular-nums ${
                      currentMonthSummary.monthNetBalance < 0
                        ? 'wl-danger-text'
                        : 'wl-text'
                    }`}
                  >
                    {formatCurrency(
                      currentMonthSummary.monthNetBalance,
                      settings.currencySymbol
                    )}
                  </div>
                  <div className="mt-0.5 text-xs wl-text-muted">
                    {currentMonthSummary.monthNetBalance >= 0
                      ? 'Remaining this month'
                      : 'Expenses exceed income'}
                  </div>
                </div>
              </div>
            </section>

            {/* Simple Logging Options */}
            <div ref={logFormRef} className="min-w-0">
              <QuickLogForm
                currencySymbol={settings.currencySymbol}
                editingTransaction={editingTx}
                isSubmitting={isSubmitting}
                onSubmitNew={handleCreateTransaction}
                onRequestEditConfirm={(existing, updated) =>
                  setPendingConfirm({ kind: 'edit', existing, updated })
                }
                onCancelEdit={() => setEditingTx(null)}
              />
            </div>

            {/* In-App Pie Chart + Editable Ratio Allocation Table */}
            <BudgetRuleSection
              summary={selectedMonthSummary}
              currencySymbol={settings.currencySymbol}
              ratio={budgetRatio}
              onChangeRatio={handleChangeRatio}
            />

            {/* Selectable Monthly Summary */}
            <MonthlySummarySection
              summary={selectedMonthSummary}
              currencySymbol={settings.currencySymbol}
              onChangeMonth={(delta) =>
                setSummaryMonth((prev) => shiftYearMonth(prev, delta))
              }
            />
          </>
        )}

        {/* PAGE 2: TRANSACTIONS (Clean History Only) */}
        {activePage === 'transactions' && (
          <div className="space-y-4 min-w-0">
            <button
              type="button"
              onClick={() => setActivePage('dashboard')}
              className="min-h-[40px] px-3 py-1.5 text-xs font-medium wl-nav-inactive inline-flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back to Dashboard</span>
            </button>

            <TransactionLedger
              transactions={transactions}
              currencySymbol={settings.currencySymbol}
              isLoading={isLoadingSheet}
              onEdit={handleStartEdit}
              onRequestDelete={(tx) =>
                setPendingConfirm({ kind: 'delete', transaction: tx })
              }
              onGoToDashboard={() => setActivePage('dashboard')}
            />
          </div>
        )}

        {/* PAGE 3: SETTINGS */}
        {activePage === 'settings' && (
          <div className="space-y-4 min-w-0">
            <button
              type="button"
              onClick={() => setActivePage('dashboard')}
              className="min-h-[40px] px-3 py-1.5 text-xs font-medium wl-nav-inactive inline-flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back to Dashboard</span>
            </button>

            <SettingsView
              userEmail={user?.email ?? ''}
              userName={user?.displayName ?? ''}
              sheetMeta={sheetMeta}
              settings={settings}
              isSyncing={isLoadingSheet || isLoggingIn}
              lastSyncedLabel={formatLastSynced(lastSyncedAt)}
              onSyncNow={refreshFromSheet}
              onRequestSaveCurrency={(next) =>
                setPendingConfirm({ kind: 'settings', nextSettings: next })
              }
              onSignOut={handleSignOut}
            />
          </div>
        )}
      </main>

      {/* Mandatory Confirmation Dialogs for Google Sheets Mutations */}
      {pendingConfirm?.kind === 'edit' && (
        <ConfirmModal
          open
          title="Update entry in Google Sheets?"
          description={`This will update row ${pendingConfirm.existing.rowNumber} in your "${sheetMeta?.title ?? 'Student Expense Tracker'}" spreadsheet.`}
          details={[
            { label: 'Date', value: pendingConfirm.updated.date },
            {
              label: 'Type & Category',
              value: `${pendingConfirm.updated.type} · ${pendingConfirm.updated.category}`,
            },
            {
              label: 'Amount',
              value: formatCurrency(
                pendingConfirm.updated.amount,
                settings.currencySymbol
              ),
            },
            {
              label: 'Note',
              value: pendingConfirm.updated.note || '—',
            },
          ]}
          confirmLabel="Confirm Update"
          tone="primary"
          isProcessing={isConfirmingAction}
          onConfirm={handleExecutePendingConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {pendingConfirm?.kind === 'delete' && (
        <ConfirmModal
          open
          title="Delete entry from Google Sheets?"
          description={`This will permanently remove row ${pendingConfirm.transaction.rowNumber} from your Google Sheet. This cannot be undone.`}
          details={[
            { label: 'Date', value: pendingConfirm.transaction.date },
            {
              label: 'Category',
              value: `${pendingConfirm.transaction.type} · ${pendingConfirm.transaction.category}`,
            },
            {
              label: 'Amount',
              value: formatCurrency(
                pendingConfirm.transaction.amount,
                settings.currencySymbol
              ),
            },
            {
              label: 'Note',
              value: pendingConfirm.transaction.note || '—',
            },
          ]}
          confirmLabel="Delete Row"
          tone="danger"
          isProcessing={isConfirmingAction}
          onConfirm={handleExecutePendingConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {pendingConfirm?.kind === 'settings' && (
        <ConfirmModal
          open
          title="Update currency settings in Google Sheets?"
          description="This will update the Settings tab inside your Google Sheet so all devices display your new currency."
          details={[
            {
              label: 'Currency Code',
              value: pendingConfirm.nextSettings.currencyCode,
            },
            {
              label: 'Symbol',
              value: pendingConfirm.nextSettings.currencySymbol,
            },
          ]}
          confirmLabel="Save Currency"
          tone="primary"
          isProcessing={isConfirmingAction}
          onConfirm={handleExecutePendingConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {pendingConfirm?.kind === 'migrate' && (
        <ConfirmModal
          open
          title="Upgrade spreadsheet columns to 8-column layout?"
          description={`This will reorganize ${transactions.length} existing row(s) into the clean 8-column format: ID, Date, Week Num, Income Amount, Income Type, Expense Amount, Expense Type, Note.`}
          details={[
            {
              label: 'Rows Preserved',
              value: String(transactions.length),
            },
            {
              label: 'New Columns',
              value: '8 columns (A:H)',
            },
          ]}
          confirmLabel="Upgrade Sheet"
          tone="primary"
          isProcessing={isConfirmingAction}
          onConfirm={handleExecutePendingConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}
    </div>
  );
}
