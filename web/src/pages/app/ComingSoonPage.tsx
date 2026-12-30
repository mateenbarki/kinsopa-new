import { BarChart3, CalendarDays } from 'lucide-react';
import { PageHeader } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/Feedback';

const PAGES = {
  calendar: {
    title: 'Calendar',
    icon: CalendarDays,
    description: 'Planning posts ahead is on its way. For now, save a draft and come back to it.',
  },
  analytics: {
    title: 'Analytics',
    icon: BarChart3,
    description: 'Soon you’ll see how your posts perform, right here.',
  },
};

export function ComingSoonPage({ page }: { page: keyof typeof PAGES }) {
  const { title, icon, description } = PAGES[page];
  return (
    <>
      <PageHeader title={title} />
      <EmptyState icon={icon} title="Coming soon" description={description} />
    </>
  );
}
