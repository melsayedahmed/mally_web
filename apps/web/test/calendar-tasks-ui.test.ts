/** Calendar tasks in the browser: the lists with their state, priority, time, deadline, repetition and link, and the actions — in Arabic and English. */
import { type CalendarTask, type TaskListResponse, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { TasksPanel } from '../src/features/tasks/TasksPanel';

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

const task = (over: Partial<CalendarTask>): CalendarTask => ({
  id: 1,
  title: 'اتصل بالمحاسب',
  description: null,
  date: '2026-12-05',
  time: null,
  deadline: null,
  category: 'call',
  priority: 'medium',
  status: 'not_started',
  state: 'today',
  recurrence: 'none',
  recurrenceUntil: null,
  seriesId: 1,
  link: null,
  remind: true,
  completedAt: null,
  cancelledAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

const LIST: TaskListResponse = {
  tasks: [
    task({ id: 1, title: 'اجتماع البنك', category: 'meeting', time: '11:00', priority: 'high', status: 'in_progress', deadline: '2026-12-07' }),
    task({ id: 2, title: 'ادفع قسط الجمعية', category: 'payment', state: 'soon', date: '2026-12-08', recurrence: 'monthly', link: { type: 'association', id: 4, name: 'جمعية العائلة', url: '/associations?association=4' } }),
    task({ id: 3, title: 'متابعة العميل', category: 'follow_up', state: 'scheduled', date: '2026-12-20', priority: 'low', link: { type: 'asset', id: 9, name: null, url: '/assets/9' } }),
  ],
  counts: { upcoming: 3, overdue: 2, completed: 5 },
};

function render() {
  const qc = new QueryClient();
  qc.setQueryData(['tasks', 'list', 'upcoming'], LIST);
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(TasksPanel, { onAdd: () => undefined, onEdit: () => undefined })))),
  );
}

describe('tasks panel (Arabic)', () => {
  it('tabs with counts, each task with its state, time, deadline, kind, repetition, link and actions', () => {
    const html = render();
    for (const x of ['المهام', 'القادمة', 'المتأخرة', 'المكتملة', '(2)', '(5)', 'مهمة جديدة', 'اجتماع البنك', '11:00', 'اجتماع', 'قيد التنفيذ', 'شهرياً', 'جمعية: جمعية العائلة', 'أصل: (محذوف)', 'اليوم', 'قريباً', 'مجدولة']) {
      expect(html, x).toContain(x);
    }
    expect(html).toContain('href="/associations?association=4"');
    for (const x of ['إكمال المهمة', 'إلغاء المهمة', 'تعديل المهمة', 'حذف المهمة', 'بدء التنفيذ']) expect(html, x).toContain(`aria-label="${x}"`);
    // The task already in progress offers no "start".
    expect(html.split('data-task="1"')[1]!.split('data-task="2"')[0]).not.toContain('بدء التنفيذ');
  });
});

describe('tasks panel (English)', () => {
  it('every fixed text is translated; the titles and linked names stay as written', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render();
    for (const x of ['Tasks', 'Upcoming', 'Overdue', 'Completed', 'New task', 'Meeting', 'Monthly', 'Complete task', 'Cancel task', 'Edit task', 'Delete task', '(deleted)']) expect(html, x).toContain(x);
    const visible = html.replace(/<[^>]+>/g, ' ').replace(/اجتماع البنك|ادفع قسط الجمعية|متابعة العميل|جمعية العائلة/g, '');
    expect(visible).not.toMatch(/[؀-ۿ]/);
  });
});
