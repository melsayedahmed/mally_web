import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorState } from '../ui/States';
import { t } from '@pfm/shared';

/**
 * A page that fails while rendering shows a recoverable error in place of the
 * page (the menu and header stay usable) instead of blanking the whole app.
 * It is reset on navigation (the shell renders it per path). Nothing about
 * the error's data is shown — only that the page could not be displayed.
 */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Page failed to render', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div data-state="error" className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <ErrorState message={t('تعذر عرض هذه الصفحة. لم يتغير أي من بياناتك — أعد المحاولة أو عد إلى الصفحة السابقة.')} onRetry={() => this.setState({ failed: false })} />
      </div>
    );
  }
}
