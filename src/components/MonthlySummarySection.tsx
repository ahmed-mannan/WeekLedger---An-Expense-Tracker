import { ChevronLeft, ChevronRight } from 'lucide-react';
import { MonthlySummary, formatCurrency } from '../lib/budgetMath';

interface MonthlySummarySectionProps {
  summary: MonthlySummary;
  currencySymbol: string;
  onChangeMonth: (delta: number) => void;
}

export function MonthlySummarySection({
  summary,
  currencySymbol,
  onChangeMonth,
}: MonthlySummarySectionProps) {
  const {
    monthLabel,
    monthIncome,
    monthHomeAllowance,
    monthDigitalSalary,
    monthExpenses,
    monthNetBalance,
    weeklyRollups,
    categoryRollups,
  } = summary;

  return (
    <section
      aria-labelledby="monthly-summary-heading"
      className="wl-card p-5 sm:p-6 space-y-5"
    >
      {/* Header + Month Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2
            id="monthly-summary-heading"
            className="text-base sm:text-lg font-semibold wl-text"
          >
            Monthly Summary
          </h2>
          <p className="mt-0.5 text-xs wl-text-muted">
            Select any month to inspect income, weekly spend, and category
            totals
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => onChangeMonth(-1)}
            aria-label="Previous month"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center wl-btn-secondary"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="min-w-[140px] text-center text-sm font-semibold wl-text whitespace-nowrap">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => onChangeMonth(1)}
            aria-label="Next month"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center wl-btn-secondary"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 3 Basic Useful Totals */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="wl-subcard p-4">
          <span className="text-xs font-medium wl-text-muted">
            Monthly Income
          </span>
          <div className="mt-1 text-xl font-bold tracking-tight tabular-nums wl-accent-text">
            {formatCurrency(monthIncome, currencySymbol)}
          </div>
          <div className="mt-1 text-xs wl-text-muted tabular-nums">
            Home {formatCurrency(monthHomeAllowance, currencySymbol)} · Bank{' '}
            {formatCurrency(monthDigitalSalary, currencySymbol)}
          </div>
        </div>

        <div className="wl-subcard p-4">
          <span className="text-xs font-medium wl-text-muted">
            Monthly Spend
          </span>
          <div className="mt-1 text-xl font-bold tracking-tight tabular-nums wl-text">
            {formatCurrency(monthExpenses, currencySymbol)}
          </div>
          <div className="mt-1 text-xs wl-text-muted tabular-nums">
            Needs {formatCurrency(summary.monthNeedsSpend, currencySymbol)} ·
            Wants {formatCurrency(summary.monthWantsSpend, currencySymbol)}
          </div>
        </div>

        <div className="wl-subcard p-4">
          <span className="text-xs font-medium wl-text-muted">
            Remaining Balance
          </span>
          <div
            className={`mt-1 text-xl font-bold tracking-tight tabular-nums ${
              monthNetBalance < 0 ? 'wl-danger-text' : 'wl-text'
            }`}
          >
            {formatCurrency(monthNetBalance, currencySymbol)}
          </div>
          <div className="mt-1 text-xs wl-text-muted">
            {monthNetBalance >= 0
              ? 'Net saved this month'
              : 'Expenses exceed income'}
          </div>
        </div>
      </div>

      {/* Weekly Breakdown + Category Totals */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2 min-w-0">
        <div className="lg:col-span-7 min-w-0">
          <h3 className="text-xs font-semibold wl-text-muted mb-2.5">
            Week-by-Week ({monthLabel})
          </h3>
          <div className="w-full min-w-0 overflow-x-auto wl-table-wrap">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="wl-table-head text-xs">
                  <th className="py-2.5 px-3 font-medium">Week</th>
                  <th className="py-2.5 px-3 font-medium text-right">Income</th>
                  <th className="py-2.5 px-3 font-medium text-right">Spent</th>
                  <th className="py-2.5 px-3 font-medium text-right">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y wl-divider tabular-nums">
                {weeklyRollups.map((w) => (
                  <tr key={w.weekNumber} className="wl-table-row transition-colors">
                    <td className="py-2.5 px-3">
                      <span className="font-medium wl-text">
                        {w.weekLabel}
                      </span>{' '}
                      <span className="text-xs wl-text-muted">
                        ({w.rangeLabel})
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right wl-text-muted">
                      {w.income > 0
                        ? formatCurrency(w.income, currencySymbol)
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right wl-text font-medium">
                      {w.totalSpend > 0
                        ? formatCurrency(w.totalSpend, currencySymbol)
                        : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-medium ${
                        w.net < 0
                          ? 'wl-danger-text'
                          : w.net > 0
                            ? 'wl-accent-text'
                            : 'wl-text-muted opacity-60'
                      }`}
                    >
                      {w.income === 0 && w.totalSpend === 0
                        ? '—'
                        : formatCurrency(w.net, currencySymbol)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5">
          <h3 className="text-xs font-semibold wl-text-muted mb-2.5">
            Spending by Category
          </h3>
          <div className="wl-table-wrap divide-y wl-divider">
            {categoryRollups.map((cat) => (
              <div
                key={cat.category}
                className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm wl-table-row"
              >
                <div className="flex items-baseline gap-2">
                  <span className="font-medium wl-text">
                    {cat.category}
                  </span>
                  <span className="text-xs wl-text-muted opacity-75">
                    {cat.bucket}
                  </span>
                </div>
                <div className="tabular-nums text-right">
                  <span className="font-semibold wl-text">
                    {formatCurrency(cat.amount, currencySymbol)}
                  </span>
                  <span className="ml-2 text-xs wl-text-muted opacity-80">
                    {cat.pctOfSpend.toFixed(0)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
