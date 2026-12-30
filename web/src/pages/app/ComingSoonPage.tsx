import { BarChart3, CalendarDays } from 'lucide-react';
import { PageHeader } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/Feedback';

const PAGES = {
  calendar: {
    title: 'Calendar',
    icon: CalendarDays,
    description: 'Scheduling is not built yet. Posts are published when you choose to publish them.',
  },
  analytics: {
    title: 'Analytics',
    icon: BarChart3,
    description: 'Analytics are not built yet. Kinsopa shows no sample or estimated numbers.',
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
