import process from 'node:process';
if (['monitor', 'snapshot'].includes(process.argv[2]))
  await import('./monitor.mjs');
else await import('./backup.mjs');
