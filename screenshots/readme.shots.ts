import { expand, scanDemo, takeShots, WIDE } from './shoot';

takeShots([
  {
    name: 'dashboard',
    size: { ...WIDE, height: 1040 },
    steps: async page => {
      await expand(page, 'monitoring');
      await expand(page, 'nextcloud');
    },
  },
  { name: 'downed-stacks', size: WIDE, steps: scanDemo },
]);
